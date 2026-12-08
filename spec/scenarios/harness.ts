// The scenarios' world (docs/testing.md, "3. Scenarios"; D65, D71): the real
// API process, `node apps/api/src/main.ts`, on its own database cloned from
// the migrated template and its own OpenFGA store. People sign up with a
// password through Better Auth and use the typed HttpApiClient with their
// session cookie; agents use Effect's McpClient with a personal token.
//
// The same database and store also back a Dispatcher in this process, for
// the one step no edge offers: running a command as an agent that MCP does
// not list (D39).
//
//   layer(Scenario.layer, { excludeTestServices: true })("A story", (it) => {
//     it.effect("...", () => Effect.gen(function* () {
//       const asha = yield* Scenario.signUp("Asha")
//       const created = yield* asha.api.spaces.create({ payload: { ... } })
//       const ledger = Scenario.booksOf(created)
//     }))
//   })
import type { Paise } from "@egre/accounting"
import { defaultModules, modules } from "@egre/api"
import { Authz, FgaConfig, OpenFga } from "@egre/authz"
import { OpenFgaTest } from "@egre/authz/testing"
import { Dispatcher } from "@egre/commands"
import { userDirectoryTest } from "@egre/commands/testing"
import { PgTestServer, TestDatabase } from "@egre/db/testing"
import { type Member, UserId } from "@egre/domain"
import { Context, Duration, Effect, Layer, Option, Schedule, Schema } from "effect"
import { McpClient, McpProtocol } from "effect/ai"
import { FetchHttpClient, HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http"
import { HttpApiClient } from "effect/http-api"
import { type ChildProcess, spawn, spawnSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { fileURLToPath } from "node:url"
import { Api } from "../../apps/api/src/Api.ts"

// ---------------------------------------------------------------------------
// The running app
// ---------------------------------------------------------------------------

const mainPath = fileURLToPath(new URL("../../apps/api/src/main.ts", import.meta.url))

export class App extends Context.Service<App, {
  // Such as http://127.0.0.1:41234
  readonly origin: string
  readonly storeId: string
  // What the process printed, for failure messages.
  readonly log: () => string
}>()("egre/spec/scenarios/App") {}

const freePort = Effect.callback<number>((resume) => {
  const server = createServer()
  server.listen(0, "127.0.0.1", () => {
    const address = server.address()
    const port = typeof address === "object" && address !== null ? address.port : 0
    server.close(() => resume(Effect.succeed(port)))
  })
})

const exited = (child: ChildProcess) =>
  Effect.callback<void>((resume) => {
    if (child.exitCode !== null || child.signalCode !== null) resume(Effect.void)
    else child.once("exit", () => resume(Effect.void))
  })

class NotReady extends Schema.TaggedError<NotReady>()("NotReady", {}) {}

// Starts main with its config in the environment, as a deploy does, and
// waits until it answers /health. SIGTERM when the scope closes.
const startApp = Effect.gen(function* () {
  const pg = yield* PgTestServer
  const db = yield* TestDatabase
  const fga = yield* OpenFga
  const storeId = yield* Effect.acquireRelease(fga.createStore("egre-scenario"), (id) => fga.deleteStore(id))
  const port = yield* freePort
  const origin = `http://127.0.0.1:${port}`
  const at = (user: string, password: string) =>
    `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${pg.host}:${pg.port}/${db.name}`

  const output: Array<string> = []
  const log = () => output.join("")
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      const child = spawn(process.execPath, [mainPath], {
        env: {
          ...process.env,
          PORT: String(port),
          DATABASE_URL: at(pg.appUser, "egre_app"),
          DATABASE_OWNER_URL: at(pg.ownerUser, pg.ownerPassword),
          FGA_API_URL: process.env.EGRE_OPENFGA_URL!,
          FGA_STORE_ID: storeId,
          BETTER_AUTH_SECRET: "scenario-secret-that-is-long-enough-0123456789",
          BETTER_AUTH_URL: origin,
          // Many people sign up from one address in a scenario.
          SIGN_INS_PER_MINUTE: "1000",
          // AI import reads canned rows, never Claude (D9).
          EGRE_TEST_EXTRACTOR: "1",
        },
        stdio: ["ignore", "pipe", "pipe"],
      })
      child.stdout?.on("data", (chunk) => output.push(String(chunk)))
      child.stderr?.on("data", (chunk) => output.push(String(chunk)))
      return child
    }),
    (child) =>
      Effect.sync(() => child.kill("SIGTERM")).pipe(
        Effect.andThen(exited(child)),
        Effect.timeoutOrElse({ duration: Duration.seconds(10), orElse: () => Effect.sync(() => child.kill("SIGKILL")) }),
      ),
  )

  yield* Effect.tryPromise(() => fetch(`${origin}/health`)).pipe(
    Effect.flatMap((response) => (response.status === 200 ? Effect.void : Effect.fail(new NotReady()))),
    Effect.retry({ schedule: Schedule.spaced("100 millis"), times: 300 }),
    Effect.timeoutOrElse({ duration: Duration.seconds(30), orElse: () => Effect.die(`main did not start:\n${log()}`) }),
    Effect.orDie,
  )
  return App.of({ origin, storeId, log })
})

const appLayer = Layer.effect(App, startApp).pipe(
  Layer.provideMerge(TestDatabase.layerWithServices),
  Layer.provideMerge(Layer.merge(PgTestServer.layer, OpenFgaTest.container)),
)

// A Dispatcher in this process over the app's database and store. It runs
// only commands no edge offers to an agent, none of which reads emails, so
// the test UserDirectory does; the app reads Better Auth's.
const dispatcherLayer = Dispatcher.layer(modules, { defaultModules }).pipe(
  Layer.provide(userDirectoryTest),
  Layer.provide(Authz.layerNoDeps),
  Layer.provide(
    Layer.effect(
      FgaConfig,
      App.useSync((app) =>
        FgaConfig.of({
          apiUrl: process.env.EGRE_OPENFGA_URL!,
          apiToken: Option.none(),
          storeId: Option.some(app.storeId),
          modelId: Option.none(),
        })),
    ),
  ),
)

// Build once per scenario file, with real time: `excludeTestServices: true`.
const layer = dispatcherLayer.pipe(Layer.provideMerge(appLayer), Layer.provideMerge(FetchHttpClient.layer))

// ---------------------------------------------------------------------------
// People and agents
// ---------------------------------------------------------------------------

export const password = "correct horse battery"

// An HttpClient for the app: paths are relative to its origin.
const appHttp = Effect.gen(function* () {
  const { origin } = yield* App
  const http = yield* HttpClient.HttpClient
  return HttpClient.mapRequest(http, HttpClientRequest.prependUrl(origin))
})

// The session cookie a Better Auth response sets, as a Cookie header value.
const sessionCookie = (response: HttpClientResponse.HttpClientResponse): string =>
  Object.values(response.cookies.cookies)
    .map((cookie) => `${cookie.name}=${cookie.valueEncoded}`)
    .join("; ")

const postAuth = (path: string, body: unknown, cookie?: string) =>
  Effect.gen(function* () {
    const http = yield* appHttp
    return yield* http.execute(
      HttpClientRequest.post(`/api/auth${path}`).pipe(
        HttpClientRequest.bodyJsonUnsafe(body),
        cookie === undefined ? (r) => r : HttpClientRequest.setHeader("cookie", cookie),
      ),
    )
  })

// The typed client, sending this cookie with every request.
const clientFor = (cookie: string) =>
  Effect.gen(function* () {
    const { origin } = yield* App
    return yield* HttpApiClient.make(Api, {
      baseUrl: origin,
      transformClient: (http) => HttpClient.mapRequest(http, HttpClientRequest.setHeader("cookie", cookie)),
    })
  })

export type Client = Effect.Success<ReturnType<typeof clientFor>>

// A person with an account, signed in.
export interface Person {
  readonly name: string
  readonly email: string
  readonly userId: UserId
  readonly cookie: string
  readonly api: Client
}

const emailOf = (name: string) => `${name.toLowerCase()}@example.com`

// Signs up with email and password; the response signs them in.
const signUp = (name: string) =>
  Effect.gen(function* () {
    const email = emailOf(name)
    const response = yield* postAuth("/sign-up/email", { email, password, name })
    if (response.status !== 200) return yield* Effect.die(`sign-up of ${name} failed: ${response.status}`)
    const { user } = (yield* response.json) as { readonly user: { readonly id: string } }
    const cookie = sessionCookie(response)
    return { name, email, userId: UserId.make(user.id), cookie, api: yield* clientFor(cookie) } satisfies Person
  }).pipe(Effect.orDie)

// A personal token the person makes for an agent (D52).
const personalToken = (person: Person) =>
  Effect.gen(function* () {
    const response = yield* postAuth("/api-key/create", { name: "agent" }, person.cookie)
    if (response.status !== 200) return yield* Effect.die(`token creation failed: ${response.status}`)
    return (yield* response.json) as { readonly key: string; readonly id: string }
  }).pipe(Effect.orDie)

// Runs `use` with an MCP client that sends this token.
const withMcp = <A, E, R>(token: string, use: (client: McpClient.McpClient) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const { origin } = yield* App
    const mcp = McpClient.layerHttp({
      name: "scenario-agent",
      version: "1",
      protocol: McpProtocol.v2025_11_25,
      url: `${origin}/mcp`,
      headers: { authorization: `Bearer ${token}` },
    }).pipe(Layer.provide(FetchHttpClient.layer))
    return yield* Effect.flatMap(McpClient.McpClient, use).pipe(Effect.provide(mcp))
  })

// The HTTP status of a typed call made with `responseMode: "response-only"`.
const status = <E, R>(call: Effect.Effect<HttpClientResponse.HttpClientResponse, E, R>) =>
  Effect.map(call, (response) => response.status)

// ---------------------------------------------------------------------------
// Money and members, as the forms take them
// ---------------------------------------------------------------------------

// Rupees as paise (D26). Whole rupees only, so no float is ever rounded.
export const rupees = (amount: number): Paise => {
  if (!Number.isSafeInteger(amount)) throw new Error(`${amount} is not a whole number of rupees`)
  return (amount * 100) as Paise
}

// A member as an entry form names one.
export const ref = (member: Member) => ({ id: member.id, handle: member.handle })

// ---------------------------------------------------------------------------
// hledger and golden files
// ---------------------------------------------------------------------------

const hledger = (args: ReadonlyArray<string>, journal: string): string => {
  // vitest.config.ts sets a UTF-8 locale, which hledger needs.
  const result = spawnSync("hledger", ["-f", "-", ...args], { input: journal, encoding: "utf8" })
  if (result.error !== undefined) throw result.error
  if (result.status !== 0 || result.stderr.trim() !== "") {
    throw new Error(`hledger ${args.join(" ")} failed (${result.status}):\n${result.stderr}`)
  }
  return result.stdout
}

// "INR -1,234.05" or "0" as paise, without floating point.
const parseAmount = (text: string): number => {
  const match = /^(?:INR )?(-?)([\d,]+)(?:\.(\d{2}))?$/.exec(text.trim())
  if (match === null) throw new Error(`Cannot read the amount ${JSON.stringify(text)}`)
  const [, sign, whole, paise] = match
  const value = Number(whole!.replace(/,/g, "")) * 100 + Number(paise ?? "0")
  return sign === "-" ? -value : value
}

// `hledger check --strict`: throws with hledger's message if it fails.
const hledgerCheck = (journal: string): void => {
  hledger(["check", "--strict"], journal)
}

// Every non-zero account balance as hledger computes it, in paise.
const hledgerBalances = (journal: string): Record<string, number> => {
  const csv = hledger(["bal", "-O", "csv", "--no-total", "--flat"], journal)
  const rows = csv.trim().split("\n").slice(1).filter((line) => line !== "")
  const balances: Record<string, number> = {}
  for (const line of rows) {
    const match = /^"(.*)","(.*)"$/.exec(line)
    if (match === null) throw new Error(`Cannot read the hledger row ${line}`)
    const amount = parseAmount(match[2]!)
    if (amount !== 0) balances[match[1]!] = amount
  }
  return balances
}

// The expected text of a golden file in spec/golden (D66). A person accepts
// new output by running once with EGRE_ACCEPT_GOLDEN=1, reading the diff and
// committing it.
const golden = (name: string, actual: string): string => {
  const path = fileURLToPath(new URL(`../golden/${name}`, import.meta.url))
  if (process.env.EGRE_ACCEPT_GOLDEN === "1") writeFileSync(path, actual)
  return readFileSync(path, "utf8")
}

// The books a new space opened in the same call: the app turns accounting on
// by default (D76).
const booksOf = <L>(created: { readonly modules: { readonly accounting?: L } }): L => {
  const ledger = created.modules.accounting
  if (ledger === undefined) throw new Error("space.create opened no books")
  return ledger
}

export const Scenario = {
  layer,
  booksOf,
  signUp,
  personalToken,
  withMcp,
  status,
  hledgerCheck,
  hledgerBalances,
  golden,
} as const
