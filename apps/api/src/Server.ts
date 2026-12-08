// Every route the API serves, as one layer. It needs a Dispatcher and the
// AuthConfig from outside: main gives it the real ones, tests a fake
// Dispatcher and a test database.
import { Effect, Layer } from "effect"
import { HttpEffect, HttpRouter, HttpServerResponse } from "effect/http"
import { HttpApiBuilder, HttpApiMiddleware } from "effect/http-api"
import { InvalidInput } from "@egre/domain"
import { Api, InputErrors } from "./Api.ts"
import { Auth, authBasePath } from "./Auth.ts"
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

// Better Auth's own routes: sign-up, sign-in, sign-out, session and tokens.
const authRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* Auth
    return HttpRouter.add("*", `${authBasePath}/*`, HttpEffect.fromWebHandler(auth.handler))
  }),
)

const healthRoute = HttpRouter.add("GET", "/health", HttpServerResponse.text("ok"))

export const appLayer = Layer.mergeAll(apiRoutes, authRoutes, mcpLayer, healthRoute).pipe(
  Layer.provide(Auth.layer),
)
