// The routes around sign-in that run no command (D79):
//   GET    /api/config           what the web app needs to show sign-in
//   GET    /api/me               the signed-in person, linked to the members
//                                 added with their email since (D81)
//   GET    /api/tokens           their personal tokens (D52)
//   POST   /api/tokens           make one; the token is in this answer only
//   DELETE /api/tokens/:tokenId  revoke one
//   POST   /api/test/sign-in     test mode only: sign in as anyone by email
// Every route but the first needs `Authorization: Bearer <session token>`.
import { InvalidInput, NotFound, Unauthenticated, type UserId } from "@egre/domain"
import { Effect, Layer, Option, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { Auth, bearerToken, SignIn, TestSignInRequest, TestSignIns } from "./Auth.ts"
import { MemberLinks } from "./MemberLinks.ts"
import { PersonalTokenId, PersonalTokens, TokenName } from "./PersonalTokens.ts"
import { Users } from "./Users.ts"

const json = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: { "cache-control": "no-store" } })

const unauthenticated = () => json(new Unauthenticated(), 401)

// A body that is not JSON, or not of the schema, is InvalidInput (422).
const bodyOf = <A>(schema: Schema.ConstraintDecoder<A>) =>
  HttpServerRequest.schemaBodyJson(schema).pipe(
    Effect.mapError((error) => new InvalidInput({ message: String(error.message) })),
  )

const decodeTokenId = Schema.decodeUnknownOption(PersonalTokenId)

const tokenJson = (record: { readonly id: string; readonly name: string; readonly createdAt: Date }) => ({
  id: record.id,
  name: record.name,
  createdAt: record.createdAt.toISOString(),
})

export const accountRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* Auth
    const signIn = yield* SignIn
    const users = yield* Users
    const tokens = yield* PersonalTokens
    const links = yield* MemberLinks
    const testSignIns = yield* Effect.serviceOption(TestSignIns)

    // Runs `use` for the signed-in person; 401 without one, 422 on bad input,
    // 404 for something of someone else's.
    const asPerson = <R>(
      use: (userId: UserId) => Effect.Effect<HttpServerResponse.HttpServerResponse, InvalidInput | NotFound, R>,
    ) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const { userId } = yield* auth.userOf(bearerToken(request.headers.authorization))
        return yield* use(userId)
      }).pipe(
        Effect.catchTags({
          Unauthenticated: () => Effect.succeed(unauthenticated()),
          InvalidInput: (error) => Effect.succeed(json(error, 422)),
          NotFound: (error) => Effect.succeed(json(error, 404)),
        }),
      )

    // The web app asks on every visit, so a member added by email since the
    // last one is linked now (D81).
    const me = asPerson((userId) =>
      Effect.gen(function* () {
        const user = yield* users.find(userId)
        if (Option.isNone(user)) return unauthenticated()
        yield* links.linkFor(user.value.id, user.value.email)
        return json({ id: user.value.id, email: user.value.email, name: user.value.name })
      })
    )

    const listTokens = asPerson((userId) => Effect.map(tokens.list(userId), (list) => json(list.map(tokenJson))))

    const createToken = asPerson((userId) =>
      Effect.gen(function* () {
        const { name } = yield* bodyOf(Schema.Struct({ name: TokenName }))
        const { token, record } = yield* tokens.create(userId, name)
        return json({ ...tokenJson(record), token }, 201)
      })
    )

    const revokeToken = asPerson((userId) =>
      Effect.gen(function* () {
        const params = yield* HttpRouter.params
        const id = decodeTokenId(params.tokenId)
        if (Option.isNone(id)) return yield* new NotFound({ resource: "token", id: params.tokenId ?? "" })
        yield* tokens.revoke(userId, id.value)
        return HttpServerResponse.empty({ status: 204 })
      })
    )

    const testSignIn = (issuer: TestSignIns["Service"]) =>
      Effect.gen(function* () {
        const profile = yield* bodyOf(TestSignInRequest)
        const token = yield* issuer.issue(profile)
        const { userId } = yield* auth.userOf(token)
        return json({ token, userId })
      }).pipe(
        Effect.catchTags({
          InvalidInput: (error) => Effect.succeed(json(error, 422)),
          Unauthenticated: () => Effect.succeed(unauthenticated()),
        }),
      )

    return Layer.mergeAll(
      HttpRouter.add("GET", "/api/config", json({ signIn: signIn.client })),
      HttpRouter.add("GET", "/api/me", me),
      HttpRouter.add("GET", "/api/tokens", listTokens),
      HttpRouter.add("POST", "/api/tokens", createToken),
      HttpRouter.add("DELETE", "/api/tokens/:tokenId", revokeToken),
      Option.match(testSignIns, {
        onNone: () => Layer.empty,
        onSome: (issuer) => HttpRouter.add("POST", "/api/test/sign-in", testSignIn(issuer)),
      }),
    )
  }),
)
