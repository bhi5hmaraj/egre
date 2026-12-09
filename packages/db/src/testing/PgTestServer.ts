import { PgClient } from "@effect/sql-pg"
import { Config, Context, Effect, Layer, Redacted } from "effect"
import * as Reactivity from "effect/reactivity/Reactivity"
import { SqlClient } from "effect/sql"
import { type ModuleMigrations, runMigrations } from "../migrations.ts"
import { startPostgres } from "./container.ts"

export const templateDatabase = "egre_template"
// The app role's password in test containers only.
export const testAppPassword = "egre_app"

// The owner's URL of the run's Postgres server, set by spec/globalSetup.ts.
const serverUrlVariable = "EGRE_TEST_POSTGRES_URL"

export interface PgServerInfo {
  readonly host: string
  readonly port: number
  readonly ownerUser: string
  readonly ownerPassword: string
}

// The Postgres server of this test run, with the migrated template database
// that each test's database is cloned from (D65).
export class PgTestServer extends Context.Service<PgTestServer, PgServerInfo & {
  readonly templateDatabase: string
  readonly appUser: string
  readonly appPassword: Redacted.Redacted
}>()("egre/db/testing/PgTestServer") {
  // Joins the server that spec/globalSetup.ts started for the whole run.
  // Build it once per test file, with `layer(PgTestServer.layer)` from
  // @effect/vitest.
  static readonly layer = Layer.effect(
    PgTestServer,
    Effect.gen(function* () {
      const url = new URL(yield* Config.String(serverUrlVariable))
      return {
        host: url.hostname,
        port: Number(url.port),
        ownerUser: decodeURIComponent(url.username),
        ownerPassword: decodeURIComponent(url.password),
        templateDatabase,
        appUser: "egre_app",
        appPassword: Redacted.make(testAppPassword),
      }
    }).pipe(Effect.orDie),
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

// Starts a Postgres container for the scope and builds the template in it,
// migrated with the core's migrations and then the modules'. Returns the
// variable that PgTestServer.layer reads, and its value.
export const startPgTestServer = (modules: ReadonlyArray<ModuleMigrations>) =>
  Effect.gen(function* () {
    const container = yield* Effect.acquireRelease(
      Effect.tryPromise(() => startPostgres()),
      (started) => Effect.promise(() => started.stop()),
    )
    const info: PgServerInfo = {
      host: container.getHost(),
      port: container.getPort(),
      ownerUser: container.getUsername(),
      ownerPassword: container.getPassword(),
    }
    yield* createTemplate(info, modules)
    return [serverUrlVariable, container.getConnectionUri()] as const
  }).pipe(Effect.orDie)

const createTemplate = (info: PgServerInfo, modules: ReadonlyArray<ModuleMigrations>) =>
  withOwnerClient(info, "postgres", (admin) =>
    Effect.gen(function* () {
      yield* admin.unsafe(`CREATE DATABASE ${templateDatabase}`).unprepared
      yield* withOwnerClient(info, templateDatabase, (owner) =>
        runMigrations(modules).pipe(Effect.provideService(SqlClient.SqlClient, owner)),
      )
      // Roles belong to the cluster, so this outlives the template.
      yield* admin.unsafe(`ALTER ROLE egre_app WITH LOGIN PASSWORD '${testAppPassword}'`).unprepared
      yield* admin.unsafe(`ALTER DATABASE ${templateDatabase} WITH IS_TEMPLATE true`).unprepared
    }),
  )
