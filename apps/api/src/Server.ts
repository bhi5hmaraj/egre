// Every route the API serves, as one layer. It needs a Dispatcher (which
// also links members by email at sign-in, MemberLinks), a
// SpaceReader, the sign-in provider (SignIn), the database as egre_app and
// Ids from outside: main gives it the real ones, tests a fake Dispatcher,
// SignIn.layerTest and a test database.
import { Config, Effect, Layer } from "effect"
import { HttpRouter, HttpServerResponse, HttpStaticServer } from "effect/http"
import { HttpApiBuilder, HttpApiMiddleware } from "effect/http-api"
import { fileURLToPath } from "node:url"
import { InvalidInput } from "@egre/domain"
import { InputErrors } from "@egre/commands/edge"
import { accountRoutes } from "./accountRoutes.ts"
import { Api } from "./Api.ts"
import { Auth } from "./Auth.ts"
import { authenticationLayer } from "./Authentication.ts"
import { handlersLayer } from "./handlers.ts"
import { mcpLayer } from "./Mcp.ts"
import { MemberLinks } from "./MemberLinks.ts"
import { PersonalTokens } from "./PersonalTokens.ts"
import { Users } from "./Users.ts"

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

// Up and migrated: the process serves only after its migrations ran. Railway
// checks /healthz; /health is the same.
const healthRoutes = Layer.mergeAll(
  HttpRouter.add("GET", "/health", HttpServerResponse.text("ok")),
  HttpRouter.add("GET", "/healthz", HttpServerResponse.text("ok")),
)

// The web app (apps/web), built to apps/web/dist, at / on the same origin as
// the API, so its calls need no CORS. A path that is not a file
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

export const appLayer = Layer.mergeAll(apiRoutes, accountRoutes, mcpLayer, healthRoutes, webRoutes).pipe(
  Layer.provide(Auth.layer),
  Layer.provide(MemberLinks.layer),
  Layer.provide(Layer.merge(Users.layer, PersonalTokens.layer)),
)
