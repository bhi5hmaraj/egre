// Sign-in with Clerk (D79), against the real @clerk/backend: session tokens
// are checked networkless with the instance's public key (CLERK_JWT_KEY), and
// a new user's profile comes from a stand-in for Clerk's Backend API. A token
// that is malformed, signed by another key, expired, not yet valid, made for
// another origin or still pending is refused, and so is a user whose primary
// email is not verified.
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Option, Redacted } from "effect"
import { generateKeyPairSync, type KeyObject, sign } from "node:crypto"
import { createServer } from "node:http"
import { SignIn } from "../../apps/api/src/Auth.ts"
import { ClerkConfig, clerkSignInLayer } from "../../apps/api/src/Clerk.ts"

const appUrl = "https://egre.example.com"

const keyPair = () => generateKeyPairSync("rsa", { modulusLength: 2048 })
const instance = keyPair()
const stranger = keyPair()

const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")

// Clerk names the kind of a token in its header: a session token, or
// another kind, such as a machine's.
const sessionCategory = "cl_B7d4PD111AAA"
const machineCategory = "cl_B7d4PD333AAA"

// A session token as Clerk makes one: RS256, signed by `key`.
const tokenOf = (claims: Record<string, unknown>, key: KeyObject = instance.privateKey, header: object = {}) => {
  const head = base64url({ alg: "RS256", typ: "JWT", kid: "ins_test", cat: sessionCategory, ...header })
  const body = base64url(claims)
  const signature = sign("RSA-SHA256", Buffer.from(`${head}.${body}`), key).toString("base64url")
  return `${head}.${body}.${signature}`
}

const now = () => Math.floor(Date.now() / 1000)
const session = (overrides: Record<string, unknown> = {}) => ({
  sub: "user_asha",
  sid: "sess_1",
  azp: appUrl,
  iss: "https://clerk.egre.example.com",
  iat: now() - 5,
  nbf: now() - 10,
  exp: now() + 60,
  ...overrides,
})

// Clerk's users, as its Backend API returns them.
const email = (id: string, address: string, status: string) => ({
  id,
  object: "email_address",
  email_address: address,
  verification: { status, strategy: "email_code" },
  linked_to: [],
})
const clerkUsers: Record<string, object> = {
  user_asha: {
    object: "user",
    id: "user_asha",
    primary_email_address_id: "idn_2",
    email_addresses: [email("idn_1", "old@example.com", "verified"), email("idn_2", "asha@example.com", "verified")],
    first_name: "Asha",
    last_name: "Rao",
    username: null,
  },
  user_unverified: {
    object: "user",
    id: "user_unverified",
    primary_email_address_id: "idn_3",
    email_addresses: [email("idn_3", "meera@example.com", "unverified"), email("idn_4", "m@example.com", "verified")],
    first_name: "Meera",
    last_name: null,
  },
  user_no_email: { object: "user", id: "user_no_email", primary_email_address_id: null, email_addresses: [] },
  user_nameless: {
    object: "user",
    id: "user_nameless",
    primary_email_address_id: "idn_5",
    email_addresses: [email("idn_5", "dev@example.com", "verified")],
    first_name: null,
    last_name: null,
    username: null,
  },
}

// A stand-in for Clerk's Backend API: GET /v1/users/{id}.
const clerkApi = Effect.acquireRelease(
  Effect.callback<{ readonly url: string; readonly close: () => void }>((resume) => {
    const server = createServer((request, response) => {
      const id = /^\/v1\/users\/([^/?]+)/.exec(request.url ?? "")?.[1]
      const user = id === undefined ? undefined : clerkUsers[id]
      response.writeHead(user === undefined ? 404 : 200, { "content-type": "application/json" })
      response.end(JSON.stringify(user ?? { errors: [{ code: "resource_not_found", message: "not found" }] }))
    })
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      const port = typeof address === "object" && address !== null ? address.port : 0
      resume(Effect.succeed({ url: `http://127.0.0.1:${port}`, close: () => server.close() }))
    })
  }),
  ({ close }) => Effect.sync(close),
)

const clerkLayer = clerkSignInLayer.pipe(
  Layer.provide(
    Layer.effect(
      ClerkConfig,
      Effect.map(clerkApi, ({ url }) =>
        ClerkConfig.of({
          secretKey: Redacted.make("sk_test_not-a-real-key"),
          publishableKey: "pk_test_not-a-real-key",
          jwtKey: Option.some(instance.publicKey.export({ type: "spki", format: "pem" }).toString()),
          appUrl,
          apiUrl: Option.some(url),
        })),
    ),
  ),
)

const verify = (token: string) => SignIn.use((signIn) => signIn.verify(token))
const profile = (subject: string) => SignIn.use((signIn) => signIn.profile(subject))
const refused = <A, R>(effect: Effect.Effect<A, unknown, R>) =>
  Effect.map(Effect.flip(effect), (error) => (error as { readonly _tag: string })._tag)

describe("sign-in with Clerk", () => {
  it.layer(clerkLayer, { excludeTestServices: true })((it) => {
    it.effect("tells the web app its publishable key", () =>
      Effect.gen(function* () {
        const signIn = yield* SignIn
        assert.deepStrictEqual(signIn.client, { kind: "clerk", publishableKey: "pk_test_not-a-real-key" })
      }))

    it.effect("accepts a session token of the instance, made for the app's origin", () =>
      Effect.gen(function* () {
        assert.strictEqual(yield* verify(tokenOf(session())), "user_asha")
      }))

    it.effect("refuses a malformed token, a personal token and a token signed by another key", () =>
      Effect.gen(function* () {
        assert.strictEqual(yield* refused(verify("")), "Unauthenticated")
        assert.strictEqual(yield* refused(verify("not.a.jwt")), "Unauthenticated")
        assert.strictEqual(yield* refused(verify("egre_abcdefghijklmnopqrstuvwxyz")), "Unauthenticated")
        assert.strictEqual(yield* refused(verify(tokenOf(session(), stranger.privateKey))), "Unauthenticated")
        // The claims of a good token under another token's signature.
        const [head, , signature] = tokenOf(session()).split(".")
        const forged = `${head}.${base64url(session({ sub: "user_mallory" }))}.${signature}`
        assert.strictEqual(yield* refused(verify(forged)), "Unauthenticated")
        assert.strictEqual(yield* refused(verify(tokenOf(session(), instance.privateKey, { alg: "none" }))), "Unauthenticated")
        // A token of the instance that is not a session token.
        assert.strictEqual(yield* refused(verify(tokenOf(session(), instance.privateKey, { cat: machineCategory }))), "Unauthenticated")
      }))

    it.effect("refuses an expired token and one not valid yet", () =>
      Effect.gen(function* () {
        assert.strictEqual(yield* refused(verify(tokenOf(session({ iat: now() - 120, nbf: now() - 120, exp: now() - 60 })))), "Unauthenticated")
        assert.strictEqual(yield* refused(verify(tokenOf(session({ exp: undefined })))), "Unauthenticated")
        assert.strictEqual(yield* refused(verify(tokenOf(session({ nbf: now() + 120, iat: now() + 120 })))), "Unauthenticated")
      }))

    it.effect("refuses a token made for another origin, or for none", () =>
      Effect.gen(function* () {
        assert.strictEqual(yield* refused(verify(tokenOf(session({ azp: "https://evil.example.com" })))), "Unauthenticated")
        assert.strictEqual(yield* refused(verify(tokenOf(session({ azp: `${appUrl}/` })))), "Unauthenticated")
        assert.strictEqual(yield* refused(verify(tokenOf(session({ azp: undefined })))), "Unauthenticated")
      }))

    it.effect("refuses a session that is still pending, and a token with no subject", () =>
      Effect.gen(function* () {
        assert.strictEqual(yield* refused(verify(tokenOf(session({ sts: "pending" })))), "Unauthenticated")
        assert.strictEqual(yield* refused(verify(tokenOf(session({ sub: undefined })))), "Unauthenticated")
      }))

    it.effect("reads the verified primary email and the name of a user", () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* profile("user_asha"), { email: "asha@example.com", name: "Asha Rao" })
        // No name: the email stands in.
        assert.deepStrictEqual(yield* profile("user_nameless"), { email: "dev@example.com", name: "dev@example.com" })
      }))

    it.effect("refuses a user whose primary email is not verified, who has none, or who does not exist", () =>
      Effect.gen(function* () {
        // A verified address that is not the primary one does not count.
        assert.strictEqual(yield* refused(profile("user_unverified")), "Unauthenticated")
        assert.strictEqual(yield* refused(profile("user_no_email")), "Unauthenticated")
        assert.strictEqual(yield* refused(profile("user_gone")), "Unauthenticated")
      }))
  })
})
