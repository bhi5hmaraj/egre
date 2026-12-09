// Sign-in with Clerk (D79). This file is the only place that knows Clerk.
// The browser signs in with Clerk's own screens and sends its short-lived
// session token as a Bearer token. Here the token's signature, expiry and
// authorized party (the app's public origin) are checked with
// @clerk/backend: networkless with CLERK_JWT_KEY, otherwise with Clerk's
// keys fetched once with CLERK_SECRET_KEY. The first time a Clerk user signs
// in, their verified primary email is read from Clerk's API (Users.link).
// Its tests use keys they make and a stand-in for Clerk's API; a real Clerk
// instance is not tested (TD48).
import { createClerkClient, verifyToken } from "@clerk/backend"
import { Email, Unauthenticated } from "@egre/domain"
import { Config, Context, Effect, Layer, Option, Redacted, Schema } from "effect"
import { SignIn } from "./Auth.ts"

// An origin such as https://egre-production.up.railway.app: no path, no
// trailing slash, as browsers send it and Clerk puts it in `azp`.
const Origin = Schema.String.check(
  Schema.isPattern(/^https?:\/\/[^/\s]+$/, { message: "APP_URL is an origin such as https://egre.example.com" }),
)

export class ClerkConfig extends Context.Service<ClerkConfig, {
  readonly secretKey: Redacted.Redacted
  // Public: the web app gets it from GET /api/config.
  readonly publishableKey: string
  // The PEM public key of the Clerk instance, for networkless checks.
  readonly jwtKey: Option.Option<string>
  // The app's public origin. A token made for any other origin is refused.
  readonly appUrl: string
  // Clerk's Backend API. Tests point it at a stand-in.
  readonly apiUrl: Option.Option<string>
}>()("egre/api/ClerkConfig") {
  static readonly layer = Layer.effect(
    ClerkConfig,
    Effect.gen(function* () {
      return ClerkConfig.of({
        secretKey: yield* Config.Redacted("CLERK_SECRET_KEY"),
        publishableKey: yield* Config.String("CLERK_PUBLISHABLE_KEY"),
        jwtKey: yield* Config.option(Config.String("CLERK_JWT_KEY")),
        appUrl: yield* Config.schema(Origin, "APP_URL"),
        apiUrl: yield* Config.option(Config.String("CLERK_API_URL")),
      })
    }),
  )
}

const decodeEmail = Schema.decodeUnknownOption(Email)

// Clerk's answers are bounded so a slow Clerk fails the request, not the
// server.
const clerkTimeout = "10 seconds"

export const clerkSignInLayer = Layer.effect(
  SignIn,
  Effect.gen(function* () {
    const config = yield* ClerkConfig
    const secretKey = Redacted.value(config.secretKey)
    const apiUrl = Option.getOrUndefined(config.apiUrl)
    const clerk = createClerkClient({ secretKey, ...(apiUrl === undefined ? {} : { apiUrl }) })

    const verify = Effect.fn("Clerk.verify")(
      function* (token: string) {
        const payload = yield* Effect.tryPromise(() =>
          verifyToken(token, {
            secretKey,
            jwtKey: Option.getOrUndefined(config.jwtKey),
            apiUrl,
            authorizedParties: [config.appUrl],
          })
        ).pipe(Effect.mapError(() => new Unauthenticated()))
        // A session that still has a task to finish, such as choosing an
        // organization, is not signed in yet.
        if (typeof payload.sub !== "string" || payload.sub === "" || payload.sts === "pending") {
          return yield* new Unauthenticated()
        }
        return payload.sub
      },
      Effect.timeoutOrElse({ duration: clerkTimeout, orElse: () => Effect.fail(new Unauthenticated()) }),
    )

    // The verified primary email, and a name to show: the full name, else
    // the username, else the email.
    const profile = Effect.fn("Clerk.profile")(
      function* (subject: string) {
        const user = yield* Effect.tryPromise(() => clerk.users.getUser(subject)).pipe(
          Effect.mapError(() => new Unauthenticated()),
        )
        const primary = user.emailAddresses.find((address) => address.id === user.primaryEmailAddressId)
        if (primary === undefined || primary.verification?.status !== "verified") {
          return yield* new Unauthenticated()
        }
        const email = decodeEmail(primary.emailAddress)
        if (Option.isNone(email)) return yield* new Unauthenticated()
        const name = [user.fullName, user.username].map((n) => n?.trim() ?? "").find((n) => n !== "")
        return { email: email.value, name: name ?? email.value }
      },
      Effect.timeoutOrElse({ duration: clerkTimeout, orElse: () => Effect.fail(new Unauthenticated()) }),
    )

    return SignIn.of({ client: { kind: "clerk", publishableKey: config.publishableKey }, verify, profile })
  }),
)
