// Test mode (D79): EGRE_TEST_AUTH=1 lets anyone sign in as anyone by email,
// so main refuses it wherever people could reach it: NODE_ENV=production
// (the image sets it), on Railway, or next to a live Clerk key. Without it,
// main signs people in with Clerk, needs Clerk's keys and the app's origin,
// and has no test sign-in route. Proven on the real process (D71).
import { assert, layer } from "@effect/vitest"
import { OpenFga } from "@egre/authz"
import { OpenFgaTest } from "@egre/authz/testing"
import { PgTestServer, TestDatabase } from "@egre/db/testing"
import { Duration, Effect, Layer } from "effect"
import { spawn } from "node:child_process"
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

// The environment a deploy gives main: the test runner's markers removed.
const deployEnv = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && !/^(NODE_ENV|TEST|VITEST.*|EGRE_TEST_.*|CLERK_.*|RAILWAY_.*)$/.test(entry[0]),
    ),
  )

// Starts main with the database, OpenFGA and these variables. Resolves to
// "serving" once it answers /health, or "exited <code>" if it stops first.
const startMain = (env: Record<string, string>) =>
  Effect.gen(function* () {
    const pg = yield* PgTestServer
    const db = yield* TestDatabase
    const fga = yield* OpenFga
    const storeId = yield* Effect.acquireRelease(fga.createStore("egre-test-mode"), (id) => fga.deleteStore(id))
    const port = yield* freePort
    const at = (user: string, pass: string) =>
      `postgres://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${pg.host}:${pg.port}/${db.name}`
    const output: Array<string> = []
    const child = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const child = spawn(process.execPath, [mainPath], {
          env: {
            ...deployEnv(),
            PORT: String(port),
            DATABASE_URL: at(pg.appUser, "egre_app"),
            DATABASE_OWNER_URL: at(pg.ownerUser, pg.ownerPassword),
            FGA_API_URL: process.env.EGRE_OPENFGA_URL!,
            FGA_STORE_ID: storeId,
            ...env,
          },
          stdio: ["ignore", "pipe", "pipe"],
        })
        child.stdout?.on("data", (chunk) => output.push(String(chunk)))
        child.stderr?.on("data", (chunk) => output.push(String(chunk)))
        return child
      }),
      (child) => Effect.sync(() => child.kill("SIGKILL")),
    )
    const outcome = yield* Effect.callback<string>((resume) => {
      child.once("exit", (code) => resume(Effect.succeed(`exited ${code}`)))
      const poll = setInterval(() => {
        fetch(`http://127.0.0.1:${port}/health`)
          .then((response) => {
            if (response.status === 200) {
              clearInterval(poll)
              resume(Effect.succeed("serving"))
            }
          })
          .catch(() => {})
      }, 200)
      return Effect.sync(() => clearInterval(poll))
    }).pipe(Effect.timeoutOrElse({ duration: Duration.seconds(30), orElse: () => Effect.succeed("neither") }))
    return { outcome, base: `http://127.0.0.1:${port}`, log: () => output.join("") }
  })

const clerk = {
  CLERK_SECRET_KEY: "sk_test_not-a-real-key",
  CLERK_PUBLISHABLE_KEY: "pk_test_not-a-real-key",
  APP_URL: "https://egre.example.com",
}

layer(Layer.mergeAll(TestDatabase.layer, OpenFgaTest.container).pipe(Layer.provideMerge(PgTestServer.layer)), {
  excludeTestServices: true,
})("test mode", (it) => {
  it.effect("main refuses EGRE_TEST_AUTH=1 with NODE_ENV=production, on Railway, or next to a live Clerk key", () =>
    Effect.gen(function* () {
      for (
        const env of [
          { NODE_ENV: "production" },
          { RAILWAY_ENVIRONMENT_NAME: "production" },
          { RAILWAY_ENVIRONMENT_ID: "a1b2" },
          { ...clerk, CLERK_SECRET_KEY: "sk_live_not-a-real-key" },
        ]
      ) {
        const { outcome, log } = yield* startMain({ EGRE_TEST_AUTH: "1", ...env })
        assert.match(outcome, /^exited [1-9]/, `${JSON.stringify(env)}: ${log().slice(0, 2000)}`)
        assert.include(log(), "EGRE_TEST_AUTH=1 is for tests only")
      }
    }))

  it.effect("main refuses EGRE_TEST_EXTRACTOR=1 in production too", () =>
    Effect.gen(function* () {
      const { outcome, log } = yield* startMain({ ...clerk, EGRE_TEST_EXTRACTOR: "1", NODE_ENV: "production" })
      assert.match(outcome, /^exited [1-9]/, log().slice(0, 2000))
      assert.include(log(), "EGRE_TEST_EXTRACTOR=1 is for tests only")
    }))

  it.effect("without test mode, main needs Clerk's keys and the app's origin", () =>
    Effect.gen(function* () {
      for (const missing of Object.keys(clerk)) {
        const env = Object.fromEntries(Object.entries(clerk).filter(([name]) => name !== missing))
        const { outcome, log } = yield* startMain(env)
        assert.match(outcome, /^exited [1-9]/, `without ${missing}: ${log().slice(0, 2000)}`)
      }
      const { outcome } = yield* startMain({ ...clerk, APP_URL: "https://egre.example.com/path/" })
      assert.match(outcome, /^exited [1-9]/)
    }))

  it.effect("with Clerk, main serves the publishable key, has no test sign-in, and refuses unverified tokens", () =>
    Effect.gen(function* () {
      const { outcome, base, log } = yield* startMain({ ...clerk, NODE_ENV: "production" })
      assert.strictEqual(outcome, "serving", log().slice(0, 2000))
      const config = yield* Effect.promise(() => fetch(`${base}/api/config`).then((r) => r.json()))
      assert.deepStrictEqual(config, { signIn: { kind: "clerk", publishableKey: "pk_test_not-a-real-key" } })
      const testSignIn = yield* Effect.promise(() =>
        fetch(`${base}/api/test/sign-in`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "asha@example.com", name: "Asha" }),
        })
      )
      assert.strictEqual(testSignIn.status, 404)
      const spaces = yield* Effect.promise(() =>
        fetch(`${base}/v1/spaces`, { headers: { authorization: "Bearer not.a.jwt" } })
      )
      assert.strictEqual(spaces.status, 401)
    }))
})
