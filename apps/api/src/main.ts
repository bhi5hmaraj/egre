// The API process: migrate, then serve HTTP, sign-in and MCP until SIGTERM
// (D56). Config comes from the environment:
//   PORT                  port to listen on (default 3000)
//   DATABASE_URL          Postgres as egre_app, for the commands and sign-in
//                         (D41); its password becomes egre_app's at startup
//   DATABASE_OWNER_URL    Postgres as the owner, for migrations
//   WEB_DIST?             the built web app (default apps/web/dist)
//   FGA_API_URL, FGA_STORE_ID, FGA_MODEL_ID?, FGA_API_TOKEN?   OpenFGA (D7)
//   CLERK_SECRET_KEY      Clerk's secret key: checks session tokens and reads
//                         a new user's verified email (D79)
//   CLERK_PUBLISHABLE_KEY Clerk's publishable key, for the web app
//   APP_URL               the app's public origin, such as
//                         https://egre.example.com; Clerk tokens for any
//                         other origin are refused
//   CLERK_JWT_KEY?        Clerk's PEM public key, to check tokens offline
//   EGRE_TEST_AUTH?       1: sign in as anyone by email, for tests only; then
//                         no Clerk variable is read
//   OTEL_EXPORTER_OTLP_ENDPOINT?   traces, logs and metrics, when set (D58)
//   GEMINI_API_KEY?       Gemini, for AI import (D78); without it imports fail
//   GEMINI_MODEL?         The Gemini model (default gemini-4-hydrogen)
//   EGRE_TEST_EXTRACTOR?  1: canned rows instead of Gemini, for tests only
// main refuses either test switch with NODE_ENV=production or on Railway.
import { NodeHttpServer, NodeRuntime } from "@effect/platform-node"
import { PgClient } from "@effect/sql-pg"
import { Authz } from "@egre/authz"
import { SpaceReader } from "@egre/commands"
import { DbConfig, dbServicesLayer, PgLive, pgClientOptions, runMigrations, setAppRolePassword } from "@egre/db"
import { Ids } from "@egre/domain"
import { Config, Effect, Layer, Option } from "effect"
import { FetchHttpClient, HttpRouter } from "effect/http"
import { Otlp } from "effect/observability"
import { createServer } from "node:http"
import { SignIn } from "./Auth.ts"
import { modules } from "./catalog.ts"
import { ClerkConfig, clerkSignInLayer } from "./Clerk.ts"
import { dispatcherLayer } from "./dispatcher.ts"
import { appLayer } from "./Server.ts"
import { refuseInProduction } from "./testMode.ts"

// Egre's migrations, the core's and then each module's, as the owner role,
// before anything else starts. They create the app's role, egre_app, and its
// grants; then its password is set from DATABASE_URL, so a fresh database
// works with no step by hand (docs/deploy.md).
const migrations = Layer.unwrap(
  Effect.gen(function* () {
    const url = yield* Config.Redacted("DATABASE_OWNER_URL")
    const appUrl = yield* Config.Redacted("DATABASE_URL")
    return Layer.effectDiscard(Effect.andThen(runMigrations(modules), setAppRolePassword(appUrl))).pipe(
      Layer.provide(PgClient.layer({ ...pgClientOptions, url, applicationName: "egre-migrate", maxConnections: 1 })),
    )
  }),
)

// What the commands and the space reads run on (D55).
const infraLayer = Layer.mergeAll(dbServicesLayer, Authz.layer).pipe(
  Layer.provideMerge(PgLive),
  Layer.provide(DbConfig.layer),
  Layer.provideMerge(Ids.layer),
)

// OTLP export only when an endpoint is configured.
const telemetry = Layer.unwrap(
  Effect.gen(function* () {
    const endpoint = yield* Config.option(Config.String("OTEL_EXPORTER_OTLP_ENDPOINT"))
    return Option.match(endpoint, {
      onNone: () => Layer.empty,
      onSome: (baseUrl) =>
        Otlp.layerJson({ baseUrl, resource: { serviceName: "egre-api" } }).pipe(Layer.provide(FetchHttpClient.layer)),
    })
  }),
)

// Sign-in with Clerk (D79), or, with EGRE_TEST_AUTH=1, the in-memory
// sign-in for tests and its route POST /api/test/sign-in.
const signInLayer = Layer.unwrap(
  Effect.gen(function* () {
    const test = yield* Config.Boolean("EGRE_TEST_AUTH").pipe(Config.withDefault(false))
    if (!test) return clerkSignInLayer.pipe(Layer.provide(ClerkConfig.layer))
    yield* refuseInProduction("EGRE_TEST_AUTH")
    return SignIn.layerTest
  }),
)

// Both test switches are checked before anything else starts, so a test
// switch in production stops main at once, not after migrations.
const testSwitches = Layer.effectDiscard(
  Effect.gen(function* () {
    for (const name of ["EGRE_TEST_AUTH", "EGRE_TEST_EXTRACTOR"]) {
      if (yield* Config.Boolean(name).pipe(Config.withDefault(false))) yield* refuseInProduction(name)
    }
  }),
)

const server = NodeHttpServer.layerConfig(createServer, {
  port: Config.Port("PORT").pipe(Config.withDefault(3000)),
  gracefulShutdownTimeout: Config.succeed("10 seconds"),
})

// The last layer provided is built first. Sign-in goes last, so missing
// Clerk keys, or test mode in production, stop main before it touches the
// database.
export const mainLayer = HttpRouter.serve(appLayer).pipe(
  Layer.provide(Layer.merge(dispatcherLayer, SpaceReader.layer(modules)).pipe(Layer.provideMerge(infraLayer))),
  Layer.provide(server),
  Layer.provide(migrations),
  Layer.provide(telemetry),
  Layer.provide(signInLayer),
  Layer.provide(testSwitches),
)

Layer.launch(mainLayer).pipe(NodeRuntime.runMain)
