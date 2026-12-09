// Who is calling (D79). A person signs in with Clerk in the browser and
// sends its session token as `Authorization: Bearer <token>`. An agent sends
// a personal token (`egre_...`). Auth turns either into an Actor, so the rest
// of the edge never sees a token.
//
// SignIn is the sign-in provider behind an interface: Clerk in production
// (Clerk.ts, the only file that knows Clerk), and an in-memory stand-in for
// tests (SignIn.layerTest), which main refuses in production.
import { type AgentActor, Email, Unauthenticated, UserActor } from "@egre/domain"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { randomBytes } from "node:crypto"
import { MemberLinks } from "./MemberLinks.ts"
import { PersonalTokens } from "./PersonalTokens.ts"
import { type Profile, Users } from "./Users.ts"

// What the web app needs to show sign-in, served at GET /api/config.
export type SignInClient =
  | { readonly kind: "clerk"; readonly publishableKey: string }
  | { readonly kind: "test" }

export class SignIn extends Context.Service<SignIn, {
  readonly client: SignInClient
  // The subject, the provider's own user id, of a valid session token.
  readonly verify: (token: string) => Effect.Effect<string, Unauthenticated>
  // The person behind a subject: their verified primary email and a name.
  // Unauthenticated when the provider has no verified email for them.
  readonly profile: (subject: string) => Effect.Effect<Profile, Unauthenticated>
}>()("egre/api/SignIn") {
  // Sign-in for tests: TestSignIns hands out session tokens for any email,
  // kept in memory. No Clerk, no network.
  static readonly layerTest: Layer.Layer<SignIn | TestSignIns> = Layer.effectContext(
    Effect.sync(() => {
      const sessions = new Map<string, string>()
      const profiles = new Map<string, Profile>()
      const signIn = SignIn.of({
        client: { kind: "test" },
        verify: (token) =>
          Option.match(Option.fromUndefinedOr(sessions.get(token)), {
            onNone: () => Effect.fail(new Unauthenticated()),
            onSome: Effect.succeed,
          }),
        profile: (subject) =>
          Option.match(Option.fromUndefinedOr(profiles.get(subject)), {
            onNone: () => Effect.fail(new Unauthenticated()),
            onSome: Effect.succeed,
          }),
      })
      const testSignIns = TestSignIns.of({
        issue: (profile) =>
          Effect.sync(() => {
            const subject = `test_${profile.email.toLowerCase()}`
            const token = `test_session_${randomBytes(24).toString("base64url")}`
            profiles.set(subject, profile)
            sessions.set(token, subject)
            return token
          }),
      })
      return Context.make(SignIn, signIn).pipe(Context.add(TestSignIns, testSignIns))
    }),
  )
}

// Test mode only: a session token for anyone, by email. Its route,
// POST /api/test/sign-in, exists only when this service does.
export class TestSignIns extends Context.Service<TestSignIns, {
  readonly issue: (profile: Profile) => Effect.Effect<string>
}>()("egre/api/TestSignIns") {}

// The body of POST /api/test/sign-in.
export const TestSignInRequest = Schema.Struct({
  email: Email,
  name: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
})

// The token of an `Authorization: Bearer <token>` header, or "".
export const bearerToken = (authorization: string | undefined): string => {
  const match = /^Bearer\s+(.+)$/i.exec(authorization ?? "")
  return match?.[1]?.trim() ?? ""
}

export class Auth extends Context.Service<Auth, {
  // The person of a sign-in session token, linked to an Egre user the first
  // time (Users.link), and then to the members with their verified email
  // (MemberLinks, D81).
  readonly userOf: (token: string) => Effect.Effect<UserActor, Unauthenticated>
  // The agent of a personal token, acting for the user who made it (D38).
  readonly agentOf: (token: string) => Effect.Effect<AgentActor, Unauthenticated>
}>()("egre/api/Auth") {
  static readonly layer = Layer.effect(
    Auth,
    Effect.gen(function* () {
      const signIn = yield* SignIn
      const users = yield* Users
      const tokens = yield* PersonalTokens
      const links = yield* MemberLinks

      const userOf = Effect.fn("Auth.userOf")(function* (token: string) {
        if (token === "") return yield* new Unauthenticated()
        const subject = yield* signIn.verify(token)
        const linked = yield* users.linkedTo(subject)
        if (Option.isSome(linked)) return new UserActor({ userId: linked.value })
        const profile = yield* signIn.profile(subject)
        const userId = yield* users.link(subject, profile)
        // D81: the members an organizer added with this verified email.
        yield* links.linkFor(userId, profile.email)
        return new UserActor({ userId })
      })

      return Auth.of({ userOf, agentOf: tokens.agentOf })
    }),
  )
}
