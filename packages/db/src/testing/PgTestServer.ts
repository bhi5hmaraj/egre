import { PgClient } from "@effect/sql-pg"
import { Context, Effect, Layer, Redacted } from "effect"
import * as Reactivity from "effect/reactivity/Reactivity"
import { SqlClient } from "effect/sql"
import { runMigrations } from "../migrations.ts"
import { acquireRunLock, ensureRunContainer, type PgServerInfo } from "./container.ts"

export const templateDatabase = "egre_template"
// The app role's password in test containers only.
export const testAppPassword = "egre_app"

// The Postgres server for this test run, with the migrated template database
// that each test's database is cloned from (D65).
export class PgTestServer extends Context.Service<PgTestServer, PgServerInfo & {
  readonly templateDatabase: string
  readonly appUser: string
  readonly appPassword: Redacted.Redacted
}>()("egre/db/testing/PgTestServer") {
  // Starts or joins the run's container and makes sure the template exists.
  // Build it once per test file, with `layer(PgTestServer.layer)` from
  // @effect/vitest; the container itself is shared by every file of the run.
  static readonly layer = Layer.effect(
    PgTestServer,
    Effect.acquireUseRelease(
      Effect.tryPromise(() => acquireRunLock()),
      () =>
        Effect.gen(function* () {
          const { info } = yield* Effect.tryPromise(() => ensureRunContainer())
          yield* ensureTemplate(info)
          return {
            ...info,
            templateDatabase,
            appUser: "egre_app",
            appPassword: Redacted.make(testAppPassword),
          }
        }),
      (release) => Effect.sync(release),
    ).pipe(Effect.orDie),
  )
}

export type OwnerClient = PgClient.PgClient & SqlClient.SqlClient

// A client for one database, as the owner role, for the life of `use`.
export const withOwnerClient = <A, E, R>(
  info: PgServerInfo,
  database: string,
  use: (sql: OwnerClient) => Effect.Effect<A, E, R>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const sql = yield* PgClient.makeClient({
        host: info.host,
        port: info.port,
        database,
        username: info.ownerUser,
        password: Redacted.make(info.ownerPassword),
        applicationName: "egre-test-admin",
      })
      return yield* use(sql)
    }),
  ).pipe(Effect.provide(Reactivity.layer))

// Builds the template under another name and renames it when it is complete,
// so a crash halfway leaves no half-migrated template behind.
const ensureTemplate = (info: PgServerInfo) =>
  withOwnerClient(info, "postgres", (admin) =>
    Effect.gen(function* () {
      const found = yield* admin`SELECT 1 FROM pg_database WHERE datname = ${templateDatabase}`
      if (found.length > 0) return
      const building = `${templateDatabase}_build`
      yield* admin.unsafe(`DROP DATABASE IF EXISTS ${building} WITH (FORCE)`).unprepared
      yield* admin.unsafe(`CREATE DATABASE ${building}`).unprepared
      yield* withOwnerClient(info, building, (owner) =>
        runMigrations.pipe(Effect.provideService(SqlClient.SqlClient, owner)),
      )
      // Roles belong to the cluster, so this outlives the template.
      yield* admin.unsafe(`ALTER ROLE egre_app WITH LOGIN PASSWORD '${testAppPassword}'`).unprepared
      yield* admin.unsafe(`ALTER DATABASE ${building} RENAME TO ${templateDatabase}`).unprepared
      yield* admin.unsafe(`ALTER DATABASE ${templateDatabase} WITH IS_TEMPLATE true`).unprepared
    }),
  )
