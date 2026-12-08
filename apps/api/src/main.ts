// The API process: migrate, then serve HTTP, Better Auth and MCP until
// SIGTERM (D56). Config comes from the environment:
//   PORT                  port to listen on (default 3000)
//   DATABASE_URL          Postgres as egre_app, for the commands (D41)
//   DATABASE_OWNER_URL    Postgres as the owner, for migrations and Better Auth
//   FGA_API_URL, FGA_STORE_ID, FGA_MODEL_ID?, FGA_API_TOKEN?   OpenFGA (D7)
//   BETTER_AUTH_SECRET    signs sessions; BETTER_AUTH_URL? the public URL
//   OTEL_EXPORTER_OTLP_ENDPOINT?   traces, logs and metrics, when set (D58)
import { NodeHttpServer, NodeRuntime } from "@effect/platform-node"
import { PgClient } from "@effect/sql-pg"
import { Authz } from "@egre/authz"
import { DbConfig, dbServicesLayer, migrationsLayer, PgLive, pgClientOptions } from "@egre/db"
import { Ids } from "@egre/domain"
import { Config, Effect, Layer, Option } from "effect"
import { FetchHttpClient, HttpRouter } from "effect/http"
import { Otlp } from "effect/observability"
import { createServer } from "node:http"
import { AuthConfig } from "./Auth.ts"
import { dispatcherLayer } from "./dispatcher.ts"
import { appLayer } from "./Server.ts"

// Egre's migrations, as the owner role, before anything else starts.
const migrations = Layer.unwrap(
  Effect.gen(function* () {
    const url = yield* Config.Redacted("DATABASE_OWNER_URL")
    return migrationsLayer.pipe(
      Layer.provide(PgClient.layer({ ...pgClientOptions, url, applicationName: "egre-migrate", maxConnections: 1 })),
    )
  }),
)

// What the commands run on (D55).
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

export const mainLayer = HttpRouter.serve(appLayer).pipe(
  Layer.provide(dispatcherLayer.pipe(Layer.provide(infraLayer))),
  Layer.provide(AuthConfig.layer),
  Layer.provide(server),
  Layer.provide(migrations),
  Layer.provide(telemetry),
)

Layer.launch(mainLayer).pipe(NodeRuntime.runMain)
