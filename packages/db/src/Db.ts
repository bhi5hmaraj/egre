import { PgClient } from "@effect/sql-pg"
import type { CommandId } from "@egre/domain"
import { Cause, Config, Context, Effect, Layer, Redacted, Schedule, Schema, String } from "effect"
import { SqlClient } from "effect/sql"
import { SqlError } from "effect/sql/SqlError"

// Settings shared by every PgClient that Egre builds, in the app and in tests.
// Column names are snake_case in SQL and camelCase in TypeScript. JSON values
// are left alone, so command input keeps its own keys.
export const pgClientOptions = {
  transformResultNames: String.snakeToCamel,
  transformQueryNames: String.camelToSnake,
  transformJson: false,
  applicationName: "egre",
} as const

export class DbConfig extends Context.Service<DbConfig, {
  // A URL for the app role, egre_app (D41).
  readonly url: Redacted.Redacted
  readonly maxConnections: number
}>()("egre/db/DbConfig") {
  static readonly layer = Layer.effect(
    DbConfig,
    Effect.gen(function* () {
      return {
        url: yield* Config.Redacted("DATABASE_URL"),
        maxConnections: yield* Config.Int("DATABASE_MAX_CONNECTIONS").pipe(Config.withDefault(10)),
      }
    }),
  )
}

// The Postgres pool, as egre_app. A module-level constant, so that every
// user of the layer shares one pool.
export const PgLive: Layer.Layer<PgClient.PgClient | SqlClient.SqlClient, SqlError, DbConfig> = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* DbConfig
    return PgClient.layer({ ...pgClientOptions, url: config.url, maxConnections: config.maxConnections })
  }),
)

// D57: SerializationError and DeadlockError run the whole transaction again,
// never one statement. Exponential from 20 ms, jittered, at most 5 retries.
export const transientDb = Schedule.exponential("20 millis").pipe(Schedule.jittered, Schedule.upTo({ times: 5 }))

// Whether a failure (typed or a defect) is a transient database error.
export const isTransientSqlError = (u: unknown): u is SqlError =>
  u instanceof SqlError && (u.reason._tag === "SerializationError" || u.reason._tag === "DeadlockError")

// Internal marker: an attempt failed for a reason that a retry may fix. It is
// never seen outside this module.
class TransientDbFailure extends Schema.TaggedError<TransientDbFailure>()("egre/db/TransientDbFailure", {
  cause: Schema.Defect(),
}) {}

const isTransientFailure = (u: unknown): u is TransientDbFailure => u instanceof TransientDbFailure

export class Db extends Context.Service<Db, {
  // Runs `self` in one transaction with `SET LOCAL egre.command_id`, so the
  // audit trigger and the entries table know the command (D36, D40). Retries
  // the whole transaction on serialization failures and deadlocks (D57).
  // Other database failures are defects. Nested calls join the outer
  // transaction and do not retry on their own.
  readonly withCommand: (
    commandId: CommandId,
  ) => <A, E, R>(self: Effect.Effect<A, E, R>) => Effect.Effect<A, Exclude<E, SqlError>, R>
  // The same, without a command: for reads that need one snapshot, and for
  // work that is not a command (migrations, fixtures).
  readonly transaction: <A, E, R>(self: Effect.Effect<A, E, R>) => Effect.Effect<A, Exclude<E, SqlError>, R>
}>()("egre/db/Db") {
  static readonly layer = Layer.effect(
    Db,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient

      const inTransaction = Effect.serviceOption(sql.transactionService)

      const run = <A, E, R>(setup: Effect.Effect<unknown, SqlError>, self: Effect.Effect<A, E, R>) =>
        Effect.gen(function* () {
          const outer = yield* inTransaction
          const attempt = sql.withTransaction(Effect.andThen(setup, self))
          if (outer._tag === "Some") {
            // Already in a transaction: a retry here would replay only a
            // savepoint. Let the outermost call retry.
            return yield* attempt.pipe(
              Effect.catchIf(
                (e): e is SqlError => e instanceof SqlError,
                (e) => Effect.die(e),
              ),
            ) as Effect.Effect<A, Exclude<E, SqlError>, R>
          }
          return yield* attempt.pipe(
            // Transient failures arrive typed (from BEGIN, COMMIT or a raw
            // statement) or as defects (from a service that used orDie).
            Effect.catchIf(
              (e): e is SqlError => e instanceof SqlError,
              (e) => (isTransientSqlError(e) ? Effect.fail(new TransientDbFailure({ cause: e })) : Effect.die(e)),
            ),
            Effect.catchDefect((defect) =>
              isTransientSqlError(defect)
                ? Effect.fail(new TransientDbFailure({ cause: defect }))
                : Effect.failCause(Cause.die(defect)),
            ),
            Effect.retry({ schedule: transientDb, while: isTransientFailure }),
            Effect.catchIf(isTransientFailure, (e) => Effect.die(e.cause)),
          ) as Effect.Effect<A, Exclude<E, SqlError>, R>
        })

      const setCommand = (commandId: CommandId) =>
        sql`SELECT set_config('egre.command_id', ${commandId}, true)`.pipe(Effect.asVoid)

      return Db.of({
        withCommand: (commandId) => (self) =>
          run(setCommand(commandId), self).pipe(Effect.withSpan("Db.withCommand", { attributes: { commandId } })),
        transaction: (self) => run(Effect.void, self).pipe(Effect.withSpan("Db.transaction")),
      })
    }),
  )
}
