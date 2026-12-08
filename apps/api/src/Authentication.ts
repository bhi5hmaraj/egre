import { Effect, Layer } from "effect"
import { HttpServerRequest } from "effect/http"
import { Authentication } from "./Api.ts"
import { Auth } from "./Auth.ts"
import { Session } from "./Session.ts"

// The server side of the Authentication middleware: a Better Auth session
// becomes UserActor{userId}. No session is Unauthenticated, a 401.
export const authenticationLayer = Layer.effect(
  Authentication,
  Effect.gen(function* () {
    const auth = yield* Auth
    return Authentication.of({
      session: (httpEffect) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const actor = yield* auth.userOf(new globalThis.Headers(request.headers))
          return yield* Effect.provideService(httpEffect, Session, { actor })
        }),
    })
  }),
)
