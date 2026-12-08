// The edge as tests see it: the real HTTP server on an ephemeral port, real
// Better Auth on its own fresh Postgres database, and the fake Dispatcher.
// A test file builds it once with `layer(EdgeTest.layer)` from @effect/vitest.
import { PgTestServer, withOwnerClient } from "@egre/db/testing"
import { UserId } from "@egre/domain"
import { NodeHttpServer } from "@effect/platform-node"
import { Effect, Layer, Option, Redacted } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse, HttpRouter, HttpServer } from "effect/http"
import { HttpApiClient } from "effect/http-api"
import { randomUUID } from "node:crypto"
import { Api } from "../src/Api.ts"
import { AuthConfig, authBasePath } from "../src/Auth.ts"
import { appLayer } from "../src/Server.ts"
import { FakeDispatcher } from "./FakeDispatcher.ts"

// A fresh database for Better Auth, dropped when the layer is released.
// Better Auth connects as the owner, as in main (DATABASE_OWNER_URL).
const testAuthConfig = (signInsPerMinute: number, trustedProxyHops: number) => Layer.effect(
  AuthConfig,
  Effect.gen(function* () {
    const server = yield* PgTestServer
    const name = `egre_auth_${randomUUID().replaceAll("-", "")}`
    yield* Effect.acquireRelease(
      withOwnerClient(server, "postgres", (admin) => admin.unsafe(`CREATE DATABASE ${name}`).unprepared),
      () =>
        withOwnerClient(server, "postgres", (admin) =>
          admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).unprepared,
        ).pipe(Effect.ignore),
    )
    const user = encodeURIComponent(server.ownerUser)
    const password = encodeURIComponent(server.ownerPassword)
    return AuthConfig.of({
      secret: Redacted.make("edge-test-secret-that-is-long-enough-0123456789"),
      databaseUrl: Redacted.make(`postgres://${user}:${password}@${server.host}:${server.port}/${name}`),
      baseUrl: Option.none(),
      signInsPerMinute,
      trustedProxyHops,
    })
  }).pipe(Effect.orDie),
).pipe(Layer.provide(PgTestServer.layer))

// The server, with a sign-in limit high enough for a test file by default,
// and clients connecting directly (no trusted proxy) unless a test says so.
const layerWith = (options: { readonly signInsPerMinute: number; readonly trustedProxyHops?: number }) =>
  HttpRouter.serve(appLayer, { disableLogger: true, disableListenLog: true }).pipe(
    Layer.provideMerge(FakeDispatcher.layer),
    Layer.provide(testAuthConfig(options.signInsPerMinute, options.trustedProxyHops ?? 0)),
    Layer.provideMerge(NodeHttpServer.layerTest),
  )

const layer = layerWith({ signInsPerMinute: 1000 })

// The server's origin, such as http://127.0.0.1:41234.
const origin = Effect.gen(function* () {
  const server = yield* HttpServer.HttpServer
  const address = server.address
  if (address._tag === "UnixPathAddress") return yield* Effect.die("the test server has no TCP address")
  return `http://127.0.0.1:${address.port}`
})

// POSTs JSON to one of Better Auth's routes and returns the response.
const postAuth = (path: string, body: unknown, cookie?: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const request = HttpClientRequest.post(`${authBasePath}${path}`).pipe(
      HttpClientRequest.bodyJsonUnsafe(body),
      cookie === undefined ? (r) => r : HttpClientRequest.setHeader("cookie", cookie),
    )
    return yield* client.execute(request)
  })

// The session cookie from a Better Auth response, as a Cookie header value.
const sessionCookie = (response: HttpClientResponse.HttpClientResponse): string =>
  response.cookies.pipe((cookies) =>
    Object.values(cookies.cookies)
      .map((cookie) => `${cookie.name}=${cookie.valueEncoded}`)
      .join("; "),
  )

// Signs up with email and password; returns the session cookie and the
// user's id.
const signUp = (email: string, password: string, name: string) =>
  Effect.gen(function* () {
    const response = yield* postAuth("/sign-up/email", { email, password, name })
    if (response.status !== 200) {
      return yield* Effect.die(`sign-up failed: ${response.status} ${yield* response.text}`)
    }
    const body = (yield* response.json) as { readonly user: { readonly id: string } }
    return { cookie: sessionCookie(response), userId: UserId.make(body.user.id) }
  })

// Signs in with email and password; returns the response.
const signIn = (email: string, password: string) => postAuth("/sign-in/email", { email, password })

// Makes a personal token for the signed-in user (D52).
const createToken = (cookie: string) =>
  Effect.gen(function* () {
    const response = yield* postAuth("/api-key/create", { name: "agent" }, cookie)
    if (response.status !== 200) {
      return yield* Effect.die(`token creation failed: ${response.status} ${yield* response.text}`)
    }
    const body = (yield* response.json) as { readonly key: string; readonly id: string }
    return body
  })

// The typed client, sending this cookie (or none) with every request.
const client = (cookie?: string) =>
  HttpApiClient.make(Api, {
    transformClient: (http) =>
      cookie === undefined ? http : HttpClient.mapRequest(http, HttpClientRequest.setHeader("cookie", cookie)),
  })

export const EdgeTest = {
  layer,
  layerWith,
  origin,
  signUp,
  signIn,
  sessionCookie,
  createToken,
  client,
} as const
