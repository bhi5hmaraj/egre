// Prove it works (D71): start the real API process, `node apps/api/src/main.ts`,
// with its config in the environment, drive it over real HTTP with fetch,
// then stop it with SIGTERM as a deploy does (D56).
import { assert, layer } from "@effect/vitest"
import { OpenFga } from "@egre/authz"
import { OpenFgaTest } from "@egre/authz/testing"
import { PgTestServer, TestDatabase } from "@egre/db/testing"
import { Duration, Effect, Layer, Schedule, Schema } from "effect"
import { McpClient, McpProtocol } from "effect/ai"
import { FetchHttpClient } from "effect/http"
import { type ChildProcess, spawn } from "node:child_process"
import { createServer } from "node:net"
import { fileURLToPath } from "node:url"

const mainPath = fileURLToPath(new URL("../../apps/api/src/main.ts", import.meta.url))

const freePort = Effect.callback<number>((resume) => {
  const server = createServer()
  server.listen(0, "127.0.0.1", () => {
    const address = server.address()
    const port = typeof address === "object" && address !== null ? address.port : 0
    server.close(() => resume(Effect.succeed(port)))
  })
})

// The process, killed when the test ends if it is still running. Its output
// is kept for the failure message.
const startMain = (env: Record<string, string>) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const child = spawn(process.execPath, [mainPath], {
        env: { ...process.env, ...env },
        stdio: ["ignore", "pipe", "pipe"],
      })
      const output: Array<string> = []
      child.stdout?.on("data", (chunk) => output.push(String(chunk)))
      child.stderr?.on("data", (chunk) => output.push(String(chunk)))
      return { child, output }
    }),
    ({ child }) => (child.exitCode === null && child.signalCode === null ? Effect.sync(() => child.kill("SIGKILL")) : Effect.void),
  )

const exited = (child: ChildProcess) =>
  Effect.callback<{ readonly code: number | null; readonly signal: string | null }>((resume) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resume(Effect.succeed({ code: child.exitCode, signal: child.signalCode }))
    } else {
      child.once("exit", (code, signal) => resume(Effect.succeed({ code, signal })))
    }
  })

class NotReady extends Schema.TaggedError<NotReady>()("NotReady", { status: Schema.Number }) {}

const call = (url: string, init?: RequestInit) => Effect.tryPromise(() => fetch(url, init))
const json = (response: Response) => Effect.promise(() => response.json() as Promise<any>)

// Real time: the test waits for a process to start and stop.
layer(Layer.mergeAll(TestDatabase.layer, OpenFgaTest.container).pipe(Layer.provideMerge(PgTestServer.layer)), {
  excludeTestServices: true,
})(
  "main",
  (it) => {
    it.effect("serves test sign-in, the API, OpenAPI and MCP from the real process, and stops on SIGTERM", () =>
      Effect.gen(function* () {
        const pg = yield* PgTestServer
        const db = yield* TestDatabase
        const fga = yield* OpenFga
        const storeId = yield* Effect.acquireRelease(fga.createStore("egre-main"), (id) => fga.deleteStore(id))
        const port = yield* freePort
        const base = `http://127.0.0.1:${port}`
        const at = (user: string, password: string) =>
          `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${pg.host}:${pg.port}/${db.name}`

        const { child, output } = yield* startMain({
          PORT: String(port),
          DATABASE_URL: at(pg.appUser, "egre_app"),
          DATABASE_OWNER_URL: at(pg.ownerUser, pg.ownerPassword),
          FGA_API_URL: process.env.EGRE_OPENFGA_URL!,
          FGA_STORE_ID: storeId,
          // Sign in as anyone by email; no Clerk (D79).
          EGRE_TEST_AUTH: "1",
        })
        const log = () => output.join("")

        // Up: it migrated and listens.
        const health = yield* call(`${base}/health`).pipe(
          Effect.flatMap((response) =>
            response.status === 200 ? Effect.succeed(response) : Effect.fail(new NotReady({ status: response.status })),
          ),
          Effect.retry({ schedule: Schedule.spaced("200 millis"), times: 100 }),
          Effect.timeoutOrElse({
            duration: Duration.seconds(30),
            orElse: () => Effect.die(`main did not start:\n${log()}`),
          }),
        )
        assert.strictEqual(yield* Effect.promise(() => health.text()), "ok")
        // Railway's health check.
        assert.strictEqual((yield* call(`${base}/healthz`)).status, 200)

        // The web app learns how people sign in.
        assert.deepStrictEqual(yield* json(yield* call(`${base}/api/config`)), { signIn: { kind: "test" } })

        // OpenAPI.
        const openapi = yield* json(yield* call(`${base}/openapi.json`))
        const operations = Object.values(openapi.paths as Record<string, object>).flatMap((m) => Object.keys(m))
        // The core's 15 routes, module.enable's, member.update's, role.set's
        // and role.list's (D82) and the two space reads among them,
        // accounting's 6 for money and its 6 for AI import.
        assert.strictEqual(operations.length, 27)

        // Sign in, then reconcile through the API with the session token.
        const signIn = yield* call(`${base}/api/test/sign-in`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "asha@example.com", name: "Asha" }),
        })
        assert.strictEqual(signIn.status, 200, log())
        const session = (yield* json(signIn)) as { token: string; userId: string }
        const authorization = `Bearer ${session.token}`
        // The first sign-in made an Egre user with that email.
        const users = yield* db.asOwner((sql) => sql<{ id: string; email: string }>`SELECT id, email FROM users`)
        assert.deepStrictEqual(users.map((u) => [u.id, u.email]), [[session.userId, "asha@example.com"]])

        assert.strictEqual((yield* call(`${base}/v1/spaces`, { method: "POST" })).status, 401)
        const created = yield* call(`${base}/v1/spaces`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization, "idempotency-key": "first-event" },
          body: JSON.stringify({ kind: "event", slug: "retreat-2026", name: "Retreat 2026", handle: "asha", displayName: "Asha" }),
        })
        assert.strictEqual(created.status, 200, log())
        const { space, modules } = yield* json(created)
        // The event's books opened in the same call (D76).
        assert.strictEqual(modules.accounting.spaceId, space.id)
        assert.match(modules.accounting.id, /^[0-9a-f-]{36}$/)
        const members = yield* json(yield* call(`${base}/v1/spaces/${space.id}/members`, { headers: { authorization } }))
        assert.deepStrictEqual(
          members.map((m: { handle: string }) => m.handle),
          ["asha"],
        )

        // A personal token, then MCP as an agent.
        const token = yield* json(
          yield* call(`${base}/api/tokens`, {
            method: "POST",
            headers: { "content-type": "application/json", authorization },
            body: JSON.stringify({ name: "claude" }),
          }),
        )
        const tools = yield* Effect.flatMap(McpClient.McpClient, (client) => client.listTools()).pipe(
          Effect.provide(
            McpClient.layerHttp({
              name: "main-test",
              version: "1",
              protocol: McpProtocol.v2025_11_25,
              url: `${base}/mcp`,
              headers: { authorization: `Bearer ${token.token}` },
            }).pipe(Layer.provide(FetchHttpClient.layer)),
          ),
        )
        // Read and draft commands only: space.create and module.enable are
        // admin commands, which agents never run (D39). Nine of the core and
        // accounting's money (member.update among them, D81, and role.list,
        // D82), six of the AI import.
        assert.strictEqual(tools.length, 15)

        // SIGTERM: it stops serving, runs its finalizers and exits by itself,
        // with the code NodeRuntime.runMain gives an interrupted main.
        child.kill("SIGTERM")
        const exit = yield* exited(child).pipe(
          Effect.timeoutOrElse({
            duration: Duration.seconds(15),
            orElse: () => Effect.die(`main did not stop on SIGTERM:\n${log()}`),
          }),
        )
        assert.deepStrictEqual(exit, { code: 130, signal: null }, log())
      }))
  },
)
