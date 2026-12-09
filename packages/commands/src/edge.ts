// What the core and every module share at the HTTP and MCP edges (D19, D54,
// D76): who is calling, the middleware that signs the caller in, the core's
// errors and their statuses, and a typed way to run one command for a route.
// A module builds its HttpApi groups and handlers from these, and the app
// composes the groups into one API (apps/api).
//
// Imported as `@egre/commands/edge`, so the server pieces stay out of the
// command packages' main entry.
import {
  type Actor,
  Conflict,
  Forbidden,
  IdempotencyConflict,
  InvalidInput,
  InviteUnusable,
  NotFound,
  StaleVersion,
  Unauthenticated,
} from "@egre/domain"
import { Context, Effect, Layer, Schema } from "effect"
import type { HttpRouter } from "effect/http"
import {
  HttpApi,
  type HttpApiEndpoint,
  type HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSchema,
  HttpApiSecurity,
} from "effect/http-api"
import { Dispatcher } from "./dispatch.ts"

// The id of the one API the app serves. A module's groups and handlers are
// built against an API of this id, so the app's API finds them.
export const apiId = "egre"

// Every route is under this prefix.
export const apiPrefix = "/v1"

// Who is calling, as the edge proved it (D38, D55). The HTTP middleware
// provides a UserActor from the Better Auth session cookie. The MCP middleware
// provides an AgentActor from a personal token (D52). Handlers pass the actor
// to dispatch and never look at cookies or tokens themselves.
export class Session extends Context.Service<Session, {
  readonly actor: Actor
}>()("egre/api/Session") {}

// The status each error becomes (D54): one per error. A module adds its own
// errors with `withStatus`, in its `ModuleApi.errors`.
export const withStatus = <S extends Schema.Top>(schema: S, status: number) =>
  schema.pipe(HttpApiSchema.status(status))

export const UnauthenticatedError = withStatus(Unauthenticated, 401)
export const InvalidInputError = withStatus(InvalidInput, 422)

// The core's errors, which any command may fail with.
export const coreErrors = [
  withStatus(Forbidden, 403),
  withStatus(NotFound, 404),
  InvalidInputError,
  withStatus(Conflict, 409),
  withStatus(IdempotencyConflict, 409),
  withStatus(StaleVersion, 409),
  UnauthenticatedError,
  withStatus(InviteUnusable, 410),
] as const
export type CoreError = (typeof coreErrors)[number]["Type"]

// The cookie Better Auth sets on sign-in. Over HTTPS it gets the __Secure-
// prefix; the middleware reads every request header either way.
export const sessionCookieName = "better-auth.session_token"

// Signs the caller in from the Better Auth session (D52) and provides
// Session. The app gives its server side.
export class Authentication extends HttpApiMiddleware.Service<Authentication, {
  provides: Session
}>()("egre/api/Authentication", {
  error: UnauthenticatedError,
  security: { session: HttpApiSecurity.apiKey({ in: "cookie", key: sessionCookieName }) },
}) {}

// A request whose path, query, headers or body fail the command's schema is
// InvalidInput (422), as when dispatch decodes the input itself.
export class InputErrors extends HttpApiMiddleware.Service<InputErrors>()("egre/api/InputErrors", {
  error: InvalidInputError,
}) {}

// A retried write returns the first result (D32).
export const idempotencyHeader = { "idempotency-key": Schema.optional(Schema.String) } as const

// A group as the app serves it: under the prefix, with the input errors and
// the session middleware. Every group, the core's and each module's, goes
// through this, so a module cannot serve a route that skips sign-in.
export const served = <Id extends string, Endpoints extends HttpApiEndpoint.Constraint, TopLevel extends boolean>(
  group: HttpApiGroup.HttpApiGroup<Id, Endpoints, TopLevel>,
) =>
  group.middleware(InputErrors).middleware(Authentication).prefix(apiPrefix)

// An API of the app's id holding some groups. A module builds its handlers
// against one made of its own groups (`HttpApiBuilder.group(moduleApi(...),
// ...)`); the app's API holds the same group objects, so it finds them.
export const moduleApi = <const Groups extends ReadonlyArray<HttpApiGroup.Constraint>>(...groups: Groups) =>
  HttpApi.make(apiId).add(...(groups as unknown as [Groups[number]]))

// The schema of an expected error: it needs no services to decode or encode.
export type ErrorSchema = Schema.Top & { readonly DecodingServices: never; readonly EncodingServices: never }

// What a module adds to the edge (D76).
export interface ModuleApi {
  // Its groups, each `served`.
  readonly groups: ReadonlyArray<HttpApiGroup.Constraint>
  // The errors of its commands beyond the core's, each `withStatus`.
  readonly errors: ReadonlyArray<ErrorSchema>
  // The handlers of its groups. Each runs one command through dispatch, for
  // the caller the middleware signed in. (What it provides is erased here;
  // HttpApiBuilder finds each group's handlers by the group's key.)
  readonly handlers: Layer.Layer<never, never, ModuleHandlerNeeds>
}

// What a module's handlers need from the app: the middleware of `served`,
// and a Dispatcher on each request.
export type ModuleHandlerNeeds = Authentication | InputErrors | HttpRouter.Request<"Requires", Dispatcher>

// No routes: for a module with nothing to serve, and for tests.
export const noApi: ModuleApi = { groups: [], errors: [], handlers: Layer.empty }

// A catalog as the edge reads it: each command's input and success schemas.
type CatalogShape = Record<string, { readonly input: Schema.Top; readonly success: Schema.Top }>

// Runs one command of `catalog` for the signed-in actor, through dispatch
// (D36, D44). The edge never calls a command body itself. The command comes
// from the Dispatcher's own catalog, so the edge runs whatever dispatch
// knows; a name dispatch lacks is NotFound, as dispatch itself would say.
// What the command fails with is one of `errors`, or a bug, which becomes a
// defect and a 500 (D54).
export const commandRunner = <const C extends CatalogShape, const E extends ReadonlyArray<Schema.Top>>(
  _catalog: C,
  errors: E,
) => {
  const isExpected = Schema.is(Schema.Union(errors as unknown as ReadonlyArray<Schema.Top>)) as (
    u: unknown,
  ) => u is E[number]["Type"]
  return <N extends keyof C & string>(
    name: N,
    input: C[N]["input"]["Type"],
    idempotencyKey?: string | undefined,
  ): Effect.Effect<C[N]["success"]["Type"], E[number]["Type"], Dispatcher | Session> =>
    Effect.gen(function* () {
      const dispatcher = yield* Dispatcher
      const { actor } = yield* Session
      const command = dispatcher.catalog.get(name)
      if (command === undefined) return yield* new NotFound({ resource: "command", id: name })
      const result: C[N]["success"]["Type"] = yield* dispatcher.run(
        command,
        input,
        actor,
        idempotencyKey === undefined ? undefined : { idempotencyKey },
      )
      return result
    }).pipe(Effect.catch((error) => (isExpected(error) ? Effect.fail(error) : Effect.die(error))))
}
