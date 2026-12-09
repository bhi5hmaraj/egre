// D52: sign-in attempts are rate-limited, "per client address" (AuthConfig).
// In the real process outside a test environment (no NODE_ENV=test), Better
// Auth gets no client address from a direct connection: it reads only
// X-Forwarded-For. Every client without that header shares one bucket, so a
// stranger's wrong passwords lock every person out of sign-in.
//
// The two clients here connect from different addresses, 127.0.0.1 and
// 127.0.0.2, as two people on two networks would.
import { assert, layer } from "@effect/vitest"
import { OpenFga } from "@egre/authz"
import { OpenFgaTest } from "@egre/authz/testing"
import { PgTestServer, TestDatabase } from "@egre/db/testing"
import { Duration, Effect, Layer, Schedule } from "effect"
import { spawn } from "node:child_process"
import { request } from "node:http"
import { createServer } from "node:net"
import { fileURLToPath } from "node:url"

const mainPath = fileURLToPath(new URL("../../apps/api/src/main.ts", import.meta.url))
const password = "correct horse battery"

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
      (entry): entry is [string, string] => entry[1] !== undefined && !/^(NODE_ENV|TEST|VITEST.*)$/.test(entry[0]),
    ),
  )

// POST JSON from a chosen local address; resolves to the status.
const postFrom = (localAddress: string, port: number, path: string, body: unknown) =>
  Effect.callback<number>((resume) => {
    const data = JSON.stringify(body)
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "POST",
        localAddress,
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(data),
          origin: `http://127.0.0.1:${port}`,
        },
      },
      (res) => {
        res.resume()
        res.on("end", () => resume(Effect.succeed(res.statusCode ?? 0)))
      },
    )
    req.on("error", (error) => resume(Effect.die(error)))
    req.end(data)
  })

layer(Layer.mergeAll(TestDatabase.layer, OpenFgaTest.container).pipe(Layer.provideMerge(PgTestServer.layer)), {
  excludeTestServices: true,
})("regression: one sign-in bucket for everyone", (it) => {
  it.effect("wrong passwords from one address do not lock out a person at another address", () =>
    Effect.gen(function* () {
      const pg = yield* PgTestServer
      const db = yield* TestDatabase
      const fga = yield* OpenFga
      const storeId = yield* Effect.acquireRelease(fga.createStore("egre-limit"), (id) => fga.deleteStore(id))
      const port = yield* freePort
      const at = (user: string, pass: string) =>
        `postgres://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${pg.host}:${pg.port}/${db.name}`
      const output: Array<string> = []
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const child = spawn(process.execPath, [mainPath], {
            env: {
              ...deployEnv(),
              PORT: String(port),
              DATABASE_URL: at(pg.appUser, "egre_app"),
              DATABASE_OWNER_URL: at(pg.ownerUser, pg.ownerPassword),
              FGA_API_URL: process.env.EGRE_OPENFGA_URL!,
              FGA_STORE_ID: storeId,
              BETTER_AUTH_SECRET: "limit-test-secret-that-is-long-enough-0123456789",
              BETTER_AUTH_URL: `http://127.0.0.1:${port}`,
              SIGN_INS_PER_MINUTE: "3",
            },
            stdio: ["ignore", "pipe", "pipe"],
          })
          child.stdout?.on("data", (chunk) => output.push(String(chunk)))
          child.stderr?.on("data", (chunk) => output.push(String(chunk)))
          return child
        }),
        (child) => Effect.sync(() => child.kill("SIGKILL")),
      )
      yield* Effect.tryPromise(() => fetch(`http://127.0.0.1:${port}/health`)).pipe(
        Effect.filterOrFail((response) => response.status === 200, () => new Error("not ready")),
        Effect.retry({ schedule: Schedule.spaced("200 millis"), times: 150 }),
        Effect.timeoutOrElse({ duration: Duration.seconds(30), orElse: () => Effect.die(`main did not start:\n${output.join("")}`) }),
        Effect.orDie,
      )

      // Meera has an account, made from her own address.
      const signedUp = yield* postFrom("127.0.0.2", port, "/api/auth/sign-up/email", {
        email: "meera@example.com",
        password,
        name: "Meera",
      })
      assert.strictEqual(signedUp, 200, output.join(""))

      // A stranger at 127.0.0.1 guesses Asha's password three times.
      for (let attempt = 1; attempt <= 3; attempt++) {
        yield* postFrom("127.0.0.1", port, "/api/auth/sign-in/email", {
          email: "asha@example.com",
          password: `guess number ${attempt}`,
        })
      }

      // Meera, at 127.0.0.2, signs in with her right password.
      const meera = yield* postFrom("127.0.0.2", port, "/api/auth/sign-in/email", { email: "meera@example.com", password })
      assert.strictEqual(meera, 200)
    }))
})
