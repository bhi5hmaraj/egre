// A deploy starts on an empty database (docs/deploy.md; D71): the real API
// process, `node apps/api/src/main.ts`, pointed at a database with no
// tables, migrates it as the owner, sets egre_app's login from DATABASE_URL,
// and then serves the app as egre_app. Proven by signing up, creating an
// event with its books and listing it, over real HTTP.
import { assert, layer } from "@effect/vitest"
import { OpenFga } from "@egre/authz"
import { OpenFgaTest } from "@egre/authz/testing"
import { scramVerifier } from "@egre/db"
import { PgTestServer, withOwnerClient } from "@egre/db/testing"
import { Duration, Effect, Layer, Schedule, Schema } from "effect"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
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

class NotReady extends Schema.TaggedError<NotReady>()("NotReady", {}) {}

const call = (url: string, init?: RequestInit) => Effect.promise(() => fetch(url, init))
const json = (response: Response) => Effect.promise(() => response.json() as Promise<any>)

layer(Layer.merge(PgTestServer.layer, OpenFgaTest.container), { excludeTestServices: true })("a fresh database", (it) => {
  it.effect("migrates an empty database, lets egre_app in, and serves the app", () =>
    Effect.gen(function* () {
      const pg = yield* PgTestServer
      const fga = yield* OpenFga
      // An empty database: not the migrated template.
      const name = `egre_fresh_${randomUUID().replaceAll("-", "")}`
      yield* Effect.acquireRelease(
        withOwnerClient(pg, "postgres", (admin) => admin.unsafe(`CREATE DATABASE ${name}`).unprepared),
        () =>
          withOwnerClient(pg, "postgres", (admin) => admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).unprepared)
            .pipe(Effect.ignore),
      ).pipe(Effect.orDie)
      const tablesBefore = yield* withOwnerClient(pg, name, (sql) =>
        sql<{ n: number }>`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'`).pipe(
        Effect.orDie,
      )
      assert.strictEqual(tablesBefore[0]!.n, 0)

      const storeId = yield* Effect.acquireRelease(fga.createStore("egre-fresh"), (id) => fga.deleteStore(id))
      const port = yield* freePort
      const base = `http://127.0.0.1:${port}`
      const at = (user: string, password: string) =>
        `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${pg.host}:${pg.port}/${name}`
      const output: Array<string> = []
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const child = spawn(process.execPath, [mainPath], {
            env: {
              ...process.env,
              PORT: String(port),
              // The test cluster's egre_app has this password already; other
              // test files connect with it at the same time.
              DATABASE_URL: at("egre_app", "egre_app"),
              DATABASE_OWNER_URL: at(pg.ownerUser, pg.ownerPassword),
              FGA_API_URL: process.env.EGRE_OPENFGA_URL!,
              FGA_STORE_ID: storeId,
              BETTER_AUTH_SECRET: "fresh-test-secret-that-is-long-enough-0123456789",
              BETTER_AUTH_URL: base,
            },
            stdio: ["ignore", "pipe", "pipe"],
          })
          child.stdout?.on("data", (chunk) => output.push(String(chunk)))
          child.stderr?.on("data", (chunk) => output.push(String(chunk)))
          return child
        }),
        (child) => Effect.sync(() => child.kill("SIGKILL")),
      )
      const log = () => output.join("")

      // Up: /healthz answers only once the migrations ran.
      yield* Effect.tryPromise(() => fetch(`${base}/healthz`)).pipe(
        Effect.flatMap((response) => (response.status === 200 ? Effect.void : Effect.fail(new NotReady()))),
        Effect.retry({ schedule: Schedule.spaced("200 millis"), times: 150 }),
        Effect.timeoutOrElse({ duration: Duration.seconds(30), orElse: () => Effect.die(`main did not start:\n${log()}`) }),
        Effect.orDie,
      )

      // The migrations made the core's tables, accounting's schema, and
      // egre_app's grants; the role can log in.
      const made = yield* withOwnerClient(pg, name, (sql) =>
        sql<{ spaces: boolean; ledgers: boolean; app: boolean }>`
          SELECT to_regclass('public.spaces') IS NOT NULL AS spaces,
                 to_regclass('accounting.ledgers') IS NOT NULL AS ledgers,
                 has_table_privilege('egre_app', 'public.spaces', 'SELECT') AS app`).pipe(Effect.orDie)
      assert.deepStrictEqual(made[0], { spaces: true, ledgers: true, app: true }, log())

      // Sign up, create an event with its books, and see it in the list.
      const signUp = yield* call(`${base}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "asha@example.com", password: "correct horse battery", name: "Asha" }),
      })
      assert.strictEqual(signUp.status, 200, log())
      const cookie = signUp.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ")
      const created = yield* call(`${base}/v1/spaces`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ kind: "event", slug: "first", name: "First event", handle: "asha", displayName: "Asha" }),
      })
      assert.strictEqual(created.status, 200, log())
      const listed = yield* json(yield* call(`${base}/v1/spaces`, { headers: { cookie } }))
      assert.deepStrictEqual(listed.map((s: { space: { name: string } }) => s.space.name), ["First event"])
      assert.match(listed[0].modules.accounting.id, /^[0-9a-f-]{36}$/)
    }))

  it.effect("sets a login from a SCRAM verifier that Postgres accepts for the password, and only for it", () =>
    Effect.gen(function* () {
      const pg = yield* PgTestServer
      const role = `egre_scram_${randomUUID().replaceAll("-", "").slice(0, 12)}`
      const password = "it's a long one: 'quotes' and \\ too"
      yield* Effect.acquireRelease(
        withOwnerClient(pg, "postgres", (admin) =>
          admin.unsafe(`CREATE ROLE ${role} LOGIN PASSWORD '${scramVerifier(password)}'`).unprepared),
        () => withOwnerClient(pg, "postgres", (admin) => admin.unsafe(`DROP ROLE IF EXISTS ${role}`).unprepared).pipe(Effect.ignore),
      ).pipe(Effect.orDie)
      const loginAs = (secret: string) =>
        withOwnerClient({ ...pg, ownerUser: role, ownerPassword: secret }, "postgres", (sql) =>
          sql<{ who: string }>`SELECT current_user AS who`).pipe(Effect.map((rows) => rows[0]!.who), Effect.exit)
      const right = yield* loginAs(password)
      assert.isTrue(right._tag === "Success" && right.value === role)
      assert.strictEqual((yield* loginAs("pencil"))._tag, "Failure")
    }))
})
