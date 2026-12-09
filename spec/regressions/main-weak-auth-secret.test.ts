// main.ts: BETTER_AUTH_SECRET signs sessions. A missing or empty secret stops
// main (Config fails). A one-character secret does not: main starts and
// serves sign-in, and Better Auth only logs a warning.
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

const deployEnv = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && !/^(NODE_ENV|TEST|VITEST.*)$/.test(entry[0]),
    ),
  )

layer(Layer.mergeAll(TestDatabase.layer, OpenFgaTest.container).pipe(Layer.provideMerge(PgTestServer.layer)), {
  excludeTestServices: true,
})("regression: weak BETTER_AUTH_SECRET", (it) => {
  it.effect("main refuses to start with BETTER_AUTH_SECRET=a", () =>
    Effect.gen(function* () {
      const pg = yield* PgTestServer
      const db = yield* TestDatabase
      const fga = yield* OpenFga
      const storeId = yield* Effect.acquireRelease(fga.createStore("egre-secret"), (id) => fga.deleteStore(id))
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
              BETTER_AUTH_SECRET: "a",
              BETTER_AUTH_URL: `http://127.0.0.1:${port}`,
            },
            stdio: ["ignore", "pipe", "pipe"],
          })
          child.stdout?.on("data", (chunk) => output.push(String(chunk)))
          child.stderr?.on("data", (chunk) => output.push(String(chunk)))
          return child
        }),
        (child) => Effect.sync(() => child.kill("SIGKILL")),
      )
      // Either it exits, or it answers /health; whichever comes first.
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
      assert.notStrictEqual(outcome, "serving", output.join("").slice(0, 2000))
      assert.match(outcome, /^exited [1-9]/)
    }))
})
