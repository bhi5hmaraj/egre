import { PgClient } from "@effect/sql-pg"
import {
  Actor,
  type CommandId,
  CommandLogRecord,
  IdempotencyConflict,
  type LedgerId,
  NotFound,
  RowChange,
  type SpaceId,
} from "@egre/domain"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { firstRow, isUniqueViolation } from "./internal.ts"

// The command log and the row changes: who did what, and what exactly
// changed (D40). Both tables are insert-only for the app (D41); row changes
// are written only by the database trigger.
export class CommandLog extends Context.Service<CommandLog, {
  // Writes one row. Call it inside the command's transaction, so that a
  // successful command and its log row commit together; a failed command's
  // row goes in a transaction of its own.
  // IdempotencyConflict: a successful command already used the key.
  readonly record: (record: CommandLogRecord) => Effect.Effect<void, IdempotencyConflict>
  readonly get: (id: CommandId) => Effect.Effect<CommandLogRecord, NotFound>
  // The successful command of this actor that used this idempotency key, if
  // any. A key is scoped to its actor (D32).
  readonly findByIdempotencyKey: (actor: Actor, key: string) => Effect.Effect<Option.Option<CommandLogRecord>>
  // Newest first. S4 bridge: S5 lists a space's or a scope's.
  readonly listForLedger: (
    ledgerId: LedgerId,
    options?: { readonly limit?: number },
  ) => Effect.Effect<ReadonlyArray<CommandLogRecord>>
  // The row changes a command made, in order.
  readonly rowChanges: (commandId: CommandId) => Effect.Effect<ReadonlyArray<RowChange>>
  // The row changes in a space, in order: of the space, its members and
  // invites, and every module's rows that name it.
  readonly rowChangesForSpace: (spaceId: SpaceId) => Effect.Effect<ReadonlyArray<RowChange>>
}>()("egre/db/CommandLog") {
  static readonly layer = Layer.effect(
    CommandLog,
    Effect.gen(function* () {
      const sql = yield* PgClient.PgClient

      const columns = sql.literal(
        "id, name, module, space_id, ledger_id, actor, roles, input, effects, status, result, error, self_approved, request_id, idempotency_key, trace_id, started_at, finished_at",
      )
      const changeColumns = sql.literal(
        "id, table_name, row_id, space_id, op, old_row, new_row, command_id, txid, db_user, at",
      )
      const decodeRecords = Schema.decodeUnknownEffect(Schema.Array(CommandLogRecord))
      const decodeChanges = Schema.decodeUnknownEffect(Schema.Array(RowChange))
      const encodeActor = Schema.encodeEffect(Actor)

      const record = Effect.fn("CommandLog.record")(function* (record: CommandLogRecord) {
        const actor = yield* Effect.orDie(encodeActor(record.actor))
        yield* sql`
          INSERT INTO command_log ${
            sql.insert({
              id: record.id,
              name: record.name,
              module: record.module,
              spaceId: record.spaceId,
              ledgerId: record.ledgerId,
              actor: sql.json(actor),
              roles: record.roles,
              input: sql.json(record.input),
              effects: record.effects,
              status: record.status,
              result: record.result === null ? null : sql.json(record.result),
              error: record.error === null ? null : sql.json(record.error),
              selfApproved: record.selfApproved,
              requestId: record.requestId,
              idempotencyKey: record.idempotencyKey,
              traceId: record.traceId,
              startedAt: record.startedAt,
              finishedAt: record.finishedAt,
            })
          }`.pipe(
          Effect.catchIf(isUniqueViolation("command_log_idempotency_unique"), () =>
            Effect.fail(new IdempotencyConflict({ key: record.idempotencyKey ?? "" })),
          ),
          Effect.catchTag("SqlError", Effect.die),
        )
      })

      const get = Effect.fn("CommandLog.get")(function* (id: CommandId) {
        const rows = yield* Effect.orDie(sql`SELECT ${columns} FROM command_log WHERE id = ${id}`)
        return yield* firstRow(CommandLogRecord, rows, () => new NotFound({ resource: "command", id }))
      })

      const findByIdempotencyKey = Effect.fn("CommandLog.findByIdempotencyKey")(function* (actor: Actor, key: string) {
        const encoded = yield* encodeActor(actor)
        const rows = yield* sql`
          SELECT ${columns} FROM command_log
          WHERE actor_key = egre_actor_key(${sql.json(encoded)}::jsonb) AND idempotency_key = ${key}
            AND status = 'succeeded'`
        const decoded = yield* decodeRecords(rows)
        return Option.fromNullishOr(decoded[0])
      }, Effect.orDie)

      const listForLedger = Effect.fn("CommandLog.listForLedger")(function* (
        ledgerId: LedgerId,
        options?: { readonly limit?: number },
      ) {
        const rows = yield* sql`
          SELECT ${columns} FROM command_log WHERE ledger_id = ${ledgerId}
          ORDER BY recorded_at DESC, id DESC LIMIT ${options?.limit ?? 100}`
        return yield* decodeRecords(rows)
      }, Effect.orDie)

      const rowChanges = Effect.fn("CommandLog.rowChanges")(function* (commandId: CommandId) {
        const rows = yield* sql`SELECT ${changeColumns} FROM row_changes WHERE command_id = ${commandId} ORDER BY id`
        return yield* decodeChanges(rows)
      }, Effect.orDie)

      const rowChangesForSpace = Effect.fn("CommandLog.rowChangesForSpace")(function* (spaceId: SpaceId) {
        const rows = yield* sql`SELECT ${changeColumns} FROM row_changes WHERE space_id = ${spaceId} ORDER BY id`
        return yield* decodeChanges(rows)
      }, Effect.orDie)

      return CommandLog.of({ record, get, findByIdempotencyKey, listForLedger, rowChanges, rowChangesForSpace })
    }),
  )
}
