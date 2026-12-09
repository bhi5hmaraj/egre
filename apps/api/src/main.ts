// The API process: migrate, then serve HTTP, Better Auth and MCP until
// SIGTERM (D56). Config comes from the environment:
//   PORT                  port to listen on (default 3000)
//   DATABASE_URL          Postgres as egre_app, for the commands (D41); its
//                         password becomes egre_app's at startup
//   DATABASE_OWNER_URL    Postgres as the owner, for migrations and Better Auth
//   WEB_DIST?             the built web app (default apps/web/dist)
//   FGA_API_URL, FGA_STORE_ID, FGA_MODEL_ID?, FGA_API_TOKEN?   OpenFGA (D7)
//   BETTER_AUTH_SECRET    signs sessions, at least 32 characters
//   BETTER_AUTH_URL?      the public URL
//   SIGN_INS_PER_MINUTE?  sign-in attempts per client per minute (default 10, D52)
//   TRUSTED_PROXY_HOPS?   proxies in front that append to X-Forwarded-For
//                         (default 0: clients connect directly; 1 on Railway)
//   OTEL_EXPORTER_OTLP_ENDPOINT?   traces, logs and metrics, when set (D58)
//   GEMINI_API_KEY?       Gemini, for AI import (D78); without it imports fail
//   GEMINI_MODEL?         The Gemini model (default gemini-2.5-flash)
//   EGRE_TEST_EXTRACTOR?  1: canned rows instead of Gemini, for tests only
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
import { AuthConfig } from "./Auth.ts"
import { modules } from "./catalog.ts"
import { dispatcherLayer } from "./dispatcher.ts"
import { appLayer } from "./Server.ts"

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

const server = NodeHttpServer.layerConfig(createServer, {
  port: Config.Port("PORT").pipe(Config.withDefault(3000)),
  gracefulShutdownTimeout: Config.succeed("10 seconds"),
})

// The last layer provided is built first. AuthConfig goes last, so a bad
// secret stops main before it touches the database.
export const mainLayer = HttpRouter.serve(appLayer).pipe(
  Layer.provide(Layer.merge(dispatcherLayer, SpaceReader.layer(modules)).pipe(Layer.provide(infraLayer))),
  Layer.provide(server),
  Layer.provide(migrations),
  Layer.provide(telemetry),
  Layer.provide(AuthConfig.layer),
)

Layer.launch(mainLayer).pipe(NodeRuntime.runMain)
