// Every route the API serves, as one layer. It needs a Dispatcher and the
// AuthConfig from outside: main gives it the real ones, tests a fake
// Dispatcher and a test database.
import { Config, Effect, Layer, Option, Result } from "effect"
import { HttpEffect, HttpRouter, HttpServerRequest, HttpServerResponse, HttpStaticServer } from "effect/http"
import { HttpApiBuilder, HttpApiMiddleware } from "effect/http-api"
import { NetAddress } from "effect/net"
import { fileURLToPath } from "node:url"
import { InvalidInput } from "@egre/domain"
import { InputErrors } from "@egre/commands/edge"
import { Api } from "./Api.ts"
import { Auth, AuthConfig, authBasePath, ClientAddress } from "./Auth.ts"
import { authenticationLayer } from "./Authentication.ts"
import { handlersLayer } from "./handlers.ts"
import { mcpLayer } from "./Mcp.ts"

export const openApiPath = "/openapi.json"

// Request decoding failures become InvalidInput, with the schema's message.
// Response encoding failures are bugs and stay 500s.
const inputErrorsLayer = HttpApiMiddleware.layerSchemaErrorTransform(InputErrors, (error) =>
  error.kind === "Body" || error.kind === "ResponseHeaders"
    ? Effect.fail(error)
    : Effect.fail(new InvalidInput({ message: `${error.kind}: ${error.cause.message}` })),
)

// The typed API under /v1, and its OpenAPI 3.1 document.
const apiRoutes = HttpApiBuilder.layer(Api, { openapiPath: openApiPath }).pipe(
  Layer.provide(handlersLayer),
  Layer.provide([authenticationLayer, inputErrorsLayer]),
)

// D52: who the client is, decided here and nowhere else. With no proxy in
// front (hops 0), it is the peer of the socket, and X-Forwarded-For is
// ignored: the client writes it. Behind `hops` proxies that each append the
// address they saw, the client is the entry that many places from the right.
// Entries further left are the client's own words. None when there is no
// such entry or it is not an IP address.
export const clientAddressOf = (
  peer: Option.Option<string>,
  forwardedFor: string | undefined,
  hops: number,
): Option.Option<ClientAddress> =>
  (hops === 0 ? peer : Option.fromNullishOr(forwardedFor?.split(",").at(-hops))).pipe(
    Option.flatMap((text) => Result.getSuccess(NetAddress.ipFromString(text.trim()))),
    // ::ffff:203.0.113.7 and 203.0.113.7 are one client.
    Option.map((ip) => ClientAddress.make(NetAddress.formatIp(NetAddress.toCanonical(ip)))),
  )

// A request with no client address would share one sign-in bucket with every
// other such request, so one stranger could lock everyone out. It is refused.
const unknownClient = HttpServerResponse.jsonUnsafe(
  { message: "The client address is unknown, so this request is refused." },
  { status: 400 },
)

// Better Auth's own routes: sign-up, sign-in, sign-out, session and tokens.
const authRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* Auth
    const { trustedProxyHops } = yield* AuthConfig
    const route = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      // peerAddress is always the socket's peer, even if a middleware
      // rewrites remoteAddress.
      const client = clientAddressOf(request.peerAddress, request.headers["x-forwarded-for"], trustedProxyHops)
      if (Option.isNone(client)) return unknownClient
      return yield* HttpEffect.fromWebHandler((web) => auth.handler(web, client.value))
    })
    return HttpRouter.add("*", `${authBasePath}/*`, route)
  }),
)

// Up and migrated: the process serves only after its migrations ran. Railway
// checks /healthz; /health is the same.
const healthRoutes = Layer.mergeAll(
  HttpRouter.add("GET", "/health", HttpServerResponse.text("ok")),
  HttpRouter.add("GET", "/healthz", HttpServerResponse.text("ok")),
)

// The web app (apps/web), built to apps/web/dist, at / on the same origin as
// the API, so the session cookie needs no CORS. A path that is not a file
// gets index.html when a browser asks for a page, so the app's own routes
// survive a reload. WEB_DIST moves it; without a build, / is a 404.
const webRoot = Config.String("WEB_DIST").pipe(
  Config.withDefault(fileURLToPath(new URL("../../web/dist", import.meta.url))),
)
const webRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const root = yield* webRoot
    return HttpStaticServer.layer({ root, spa: true })
  }),
).pipe(Layer.orDie)

export const appLayer = Layer.mergeAll(apiRoutes, authRoutes, mcpLayer, healthRoutes, webRoutes).pipe(
  Layer.provide(Auth.layer),
)
