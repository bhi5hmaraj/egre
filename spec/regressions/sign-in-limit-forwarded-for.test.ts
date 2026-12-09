// D52: sign-in attempts are rate-limited, "per client address" (AuthConfig).
// Better Auth takes the address from X-Forwarded-For, which the client
// writes. A new value on each attempt gets a new bucket, so the limit never
// applies.
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { EdgeTest } from "../../apps/api/test-support/harness.ts"

const password = "correct horse battery"

layer(EdgeTest.layerWith({ signInsPerMinute: 3 }))("regression: sign-in limit and X-Forwarded-For", (it) => {
  it.effect("a client that changes X-Forwarded-For on each attempt is still limited", () =>
    Effect.gen(function* () {
      yield* EdgeTest.signUp("dev@example.com", password, "Dev")
      const http = yield* HttpClient.HttpClient
      const statuses: Array<number> = []
      for (let attempt = 1; attempt <= 6; attempt++) {
        const response = yield* http.execute(
          HttpClientRequest.post("/api/auth/sign-in/email").pipe(
            HttpClientRequest.setHeader("x-forwarded-for", `203.0.113.${attempt}`),
            HttpClientRequest.bodyJsonUnsafe({ email: "dev@example.com", password: `wrong password ${attempt}` }),
          ),
        )
        statuses.push(response.status)
      }
      assert.deepStrictEqual(statuses, [401, 401, 401, 429, 429, 429])
    }))
})
