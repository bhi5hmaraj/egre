// The edge as tests see it: the real HTTP server on an ephemeral port, on
// its own database cloned from the migrated template (users and personal
// tokens, as egre_app), the in-memory sign-in of test mode (SignIn.layerTest,
// D79), and the fake Dispatcher. A test file builds it once with
// `layer(EdgeTest.layer)` from @effect/vitest.
import { PgTestServer, TestDatabase } from "@egre/db/testing"
import { Ids, UserId } from "@egre/domain"
import { NodeHttpServer } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import { HttpClient, HttpClientRequest, HttpRouter, HttpServer } from "effect/http"
import { HttpApiClient } from "effect/http-api"
import { Api } from "../src/Api.ts"
import { SignIn } from "../src/Auth.ts"
import { appLayer } from "../src/Server.ts"
import { FakeDispatcher } from "./FakeDispatcher.ts"

const layer = HttpRouter.serve(appLayer, { disableLogger: true, disableListenLog: true }).pipe(
  Layer.provideMerge(FakeDispatcher.layer),
  Layer.provide(SignIn.layerTest),
  Layer.provide(Ids.layer),
  Layer.provideMerge(TestDatabase.layer),
  Layer.provide(PgTestServer.layer),
  Layer.provideMerge(NodeHttpServer.layerTest),
)

// The server's origin, such as http://127.0.0.1:41234.
const origin = Effect.gen(function* () {
  const server = yield* HttpServer.HttpServer
  const address = server.address
  if (address._tag === "UnixPathAddress") return yield* Effect.die("the test server has no TCP address")
  return `http://127.0.0.1:${address.port}`
})

// POSTs JSON, with this session or personal token as a Bearer token.
const postJson = (path: string, body: unknown, token?: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    return yield* client.execute(
      HttpClientRequest.post(path).pipe(
        HttpClientRequest.bodyJsonUnsafe(body),
        token === undefined ? (r) => r : HttpClientRequest.bearerToken(token),
      ),
    )
  })

// Signs in through test mode's route; returns the session token and the
// user's id. The same email is the same user.
const signIn = (email: string, name: string) =>
  Effect.gen(function* () {
    const response = yield* postJson("/api/test/sign-in", { email, name })
    if (response.status !== 200) {
      return yield* Effect.die(`sign-in failed: ${response.status} ${yield* response.text}`)
    }
    const body = (yield* response.json) as { readonly token: string; readonly userId: string }
    return { token: body.token, userId: UserId.make(body.userId) }
  })

// Makes a personal token for the signed-in user (D52).
const createToken = (session: string, name = "agent") =>
  Effect.gen(function* () {
    const response = yield* postJson("/api/tokens", { name }, session)
    if (response.status !== 201) {
      return yield* Effect.die(`token creation failed: ${response.status} ${yield* response.text}`)
    }
    return (yield* response.json) as { readonly token: string; readonly id: string; readonly name: string }
  })

// The typed client, sending this session token (or none) with every request.
const client = (token?: string) =>
  HttpApiClient.make(Api, {
    transformClient: (http) =>
      token === undefined ? http : HttpClient.mapRequest(http, HttpClientRequest.bearerToken(token)),
  })

export const EdgeTest = {
  layer,
  origin,
  postJson,
  signIn,
  createToken,
  client,
} as const
