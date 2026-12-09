import { PgClient } from "@effect/sql-pg"
import { Ids } from "@egre/domain"
import { Context, Effect, Layer } from "effect"
import type { SqlError } from "effect/sql/SqlError"
import { randomUUID } from "node:crypto"
import { pgClientOptions } from "../Db.ts"
import { dbServicesLayer } from "../services.ts"
import { type OwnerClient, PgTestServer, withOwnerClient } from "./PgTestServer.ts"

// One test's own database, cloned from the migrated template (D65). The
// SqlClient and PgClient it provides connect as egre_app, like the app.
export class TestDatabase extends Context.Service<TestDatabase, {
  readonly name: string
  // Runs SQL in this database as the owner role, which can do what the app
  // cannot. For fixtures and for checking guards from the other side.
  readonly asOwner: <A, E>(use: (sql: OwnerClient) => Effect.Effect<A, E>) => Effect.Effect<A, E | SqlError>
}>()("egre/db/testing/TestDatabase") {
  // A fresh database and a pool as egre_app. Dropped when the layer is
  // released. Build it per test: `it.layer(TestDatabase.layer, { buildPerTest: true })`.
  static readonly layer = Layer.unwrap(
      Effect.gen(function* () {
        const server = yield* PgTestServer
        const name = `egre_t_${randomUUID().replaceAll("-", "")}`
        yield* Effect.acquireRelease(
          withOwnerClient(server, "postgres", (admin) =>
            admin.unsafe(`CREATE DATABASE ${name} TEMPLATE ${server.templateDatabase}`).unprepared,
          ),
          () =>
            withOwnerClient(server, "postgres", (admin) =>
              admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).unprepared,
            ).pipe(Effect.ignore),
        )
        const info = Layer.succeed(TestDatabase, {
          name,
          asOwner: (use) => withOwnerClient(server, name, use),
        })
        const client = PgClient.layer({
          ...pgClientOptions,
          host: server.host,
          port: server.port,
          database: name,
          username: server.appUser,
          password: server.appPassword,
          maxConnections: 25,
        })
        return Layer.merge(info, client)
      }).pipe(Effect.orDie),
    ).pipe(Layer.orDie)

  // The fresh database with every database service, and real UUIDv7 ids.
  static readonly layerWithServices = dbServicesLayer.pipe(
    Layer.provideMerge(TestDatabase.layer),
    Layer.provideMerge(Ids.layer),
  )
}
