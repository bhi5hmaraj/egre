import { Authentication, Session } from "@egre/commands/edge"
import { Effect, Layer, Redacted } from "effect"
import { Auth } from "./Auth.ts"

// The server side of the Authentication middleware: the Bearer session
// token of a signed-in person becomes UserActor{userId} (D79). No token, or
// one that does not verify, is Unauthenticated, a 401.
export const authenticationLayer = Layer.effect(
  Authentication,
  Effect.gen(function* () {
    const auth = yield* Auth
    return Authentication.of({
      session: (httpEffect, { credential }) =>
        Effect.gen(function* () {
          const actor = yield* auth.userOf(Redacted.value(credential))
          return yield* Effect.provideService(httpEffect, Session, { actor })
        }),
    })
  }),
)
