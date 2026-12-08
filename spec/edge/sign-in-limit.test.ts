// D52: sign-in attempts are limited per client. The edge finds the client
// once: the socket's peer when clients connect directly, or the entry that
// trusted proxies appended to X-Forwarded-For. Nothing else the client
// writes can change which bucket it lands in.
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { EdgeTest } from "../../apps/api/test-support/harness.ts"

const password = "correct horse battery"

// A wrong-password sign-in with these headers; resolves to the status.
const wrongSignIn = (email: string, headers: Record<string, string>) =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient
    const response = yield* http.execute(
      HttpClientRequest.post("/api/auth/sign-in/email").pipe(
        HttpClientRequest.setHeaders(headers),
        HttpClientRequest.bodyJsonUnsafe({ email, password: "a wrong password" }),
      ),
    )
    return response.status
  })

layer(EdgeTest.layerWith({ signInsPerMinute: 3 }))("sign-in limit, clients connect directly", (it) => {
  it.effect("a client that names its own address in Better Auth's header is still limited", () =>
    Effect.gen(function* () {
      yield* EdgeTest.signUp("direct@example.com", password, "Direct")
      const statuses: Array<number> = []
      for (let attempt = 1; attempt <= 5; attempt++) {
        statuses.push(yield* wrongSignIn("direct@example.com", { "x-egre-client-address": `203.0.113.${attempt}` }))
      }
      assert.deepStrictEqual(statuses, [401, 401, 401, 429, 429])
    }))
})

layer(EdgeTest.layerWith({ signInsPerMinute: 3, trustedProxyHops: 1 }))("sign-in limit, behind one proxy", (it) => {
  it.effect("the client is the address the proxy appended; what the client wrote before it does not count", () =>
    Effect.gen(function* () {
      const statuses: Array<number> = []
      for (let attempt = 1; attempt <= 5; attempt++) {
        statuses.push(
          yield* wrongSignIn("proxied@example.com", { "x-forwarded-for": `198.51.100.${attempt}, 203.0.113.7` }),
        )
      }
      assert.deepStrictEqual(statuses, [401, 401, 401, 429, 429])

      // Another person, behind the same proxy, is not locked out.
      assert.strictEqual(yield* wrongSignIn("proxied@example.com", { "x-forwarded-for": "203.0.113.8" }), 401)
    }))

  it.effect("a request that did not come through the proxy has no client address and is refused", () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* wrongSignIn("proxied@example.com", {}), 400)
      assert.strictEqual(yield* wrongSignIn("proxied@example.com", { "x-forwarded-for": "not an address" }), 400)
    }))
})
