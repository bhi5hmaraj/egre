// D36, D38, D40, D41: the audit trail says who did what, and the app cannot
// choose it. The database sets the clock and transaction columns, and an
// entry, a row change or a snapshot names a command only if that command was
// logged, as a success with fitting effects, in the same transaction.
import { accountingTestDatabase } from "@egre/accounting/testing"
import { PgTestServer } from "@egre/db/testing"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"
import { append, makeLedger, makeMember, pgError, rawEntry, rawId, spend } from "./fixtures.ts"

layer(PgTestServer.layer)("guard: audit attribution", (it) => {
  it.layer(accountingTestDatabase, { buildPerTest: true })((it) => {
    // Logs a command with raw SQL and makes it the running command.
    const logCommand = (id: string, effects: string, status: "succeeded" | "failed" = "succeeded") =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        yield* sql`SELECT set_config('egre.command_id', ${id}, true)`
        yield* sql`
          INSERT INTO command_log (id, name, actor, input, effects, status, error, started_at, finished_at)
          VALUES (${id}, 'test.raw', '{"_tag":"system","job":"test"}'::jsonb, '{}'::jsonb, ${effects}::text[], ${status},
                  ${status === "failed" ? "{}" : null}::jsonb, now(), now())`
      })

    // Runs `body` in a transaction as egre_app and returns the failure's
    // SQLSTATE and constraint.
    const refusal = <E, R>(body: Effect.Effect<unknown, E, R>) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const error = yield* sql.withTransaction(body).pipe(Effect.flip)
        const pg = pgError(error)
        return { code: pg.code, constraint: pg.constraint }
      })

    it.effect("egre_app cannot set the clock or transaction columns of the audit tables", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const ledger = yield* makeLedger()
        for (const column of ["recorded_at", "txid"]) {
          const error = yield* sql`
            INSERT INTO command_log (id, name, actor, input, effects, status, started_at, finished_at, ${sql(column)})
            VALUES (${rawId()}, 'x', '{"_tag":"system","job":"test"}'::jsonb, '{}'::jsonb, '{post}', 'succeeded',
                    now(), now(), ${column === "txid" ? 1 : "2025-01-01"})`.pipe(Effect.flip)
          assert.strictEqual(pgError(error).code, "42501", column)
        }
        for (const column of ["created_at", "command_id", "txid"]) {
          const error = yield* sql`
            INSERT INTO accounting.entries (id, ledger_id, date, kind, payee, source, ${sql(column)})
            VALUES (${rawId()}, ${ledger.id}, '2026-01-10', 'spend', 'X', 'manual', NULL)`.pipe(Effect.flip)
          assert.strictEqual(pgError(error).code, "42501", column)
        }
        const snapshot = yield* sql`
          INSERT INTO accounting.snapshots (id, ledger_id, kind, viewer, last_seq, data, shared_at)
          VALUES (${rawId()}, ${ledger.id}, 'statement', 'full', 0, '{}', '2025-01-01')`.pipe(Effect.flip)
        assert.strictEqual(pgError(snapshot).code, "42501")
      }))

    it.effect("an entry is refused at commit under an earlier command, a failed one, or one that does not post", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const ledger = yield* makeLedger()
        const first = yield* append(ledger.id, spend(100))
        const entry = rawEntry({ id: rawId(), ledgerId: ledger.id, seq: 2, amounts: [5, -5] })
        const attempts = [
          Effect.andThen(sql`SELECT set_config('egre.command_id', ${first.commandId}, true)`, entry),
          Effect.andThen(logCommand(rawId(), "{post}", "failed"), entry),
          Effect.andThen(logCommand(rawId(), "{draft,admin}"), entry),
        ]
        for (const attempt of attempts) {
          assert.deepStrictEqual(yield* refusal(attempt), { code: "23514", constraint: "entries_command" })
        }
        yield* sql.withTransaction(Effect.andThen(logCommand(rawId(), "{post}"), entry))
      }))

    it.effect("a row change is refused at commit unless its command was logged in the same transaction", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const ledger = yield* makeLedger()
        const asha = yield* makeMember(ledger.spaceId, "asha")
        const earlier = yield* append(ledger.id, spend(100))
        const rename = sql`UPDATE members SET display_name = 'Mallory' WHERE id = ${asha.id}`
        const attempts = [
          Effect.andThen(sql`SELECT set_config('egre.command_id', ${rawId()}, true)`, rename),
          Effect.andThen(sql`SELECT set_config('egre.command_id', ${earlier.commandId}, true)`, rename),
          Effect.andThen(logCommand(rawId(), "{read}"), rename),
        ]
        for (const attempt of attempts) {
          assert.deepStrictEqual(yield* refusal(attempt), { code: "23514", constraint: "row_changes_command" })
        }
        yield* sql.withTransaction(Effect.andThen(logCommand(rawId(), "{admin}"), rename))
        const names = yield* sql<{ displayName: string }>`SELECT display_name FROM members WHERE id = ${asha.id}`
        assert.strictEqual(names[0]!.displayName, "Mallory")
      }))

    it.effect("spaces and the accounting tables are audited and checked against their command (D41, D76)", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const ledger = yield* makeLedger()
        const earlier = yield* append(ledger.id, spend(100))
        const draftId = rawId()
        yield* sql.withTransaction(
          Effect.andThen(
            logCommand(rawId(), "{draft}"),
            sql`
              INSERT INTO accounting.drafts (id, ledger_id, submitted_by, payload)
              VALUES (${draftId}, ${ledger.id}, '{"_tag":"system","job":"test"}'::jsonb, '{}'::jsonb)`,
          ),
        )
        const changes = [
          ["spaces", sql`UPDATE spaces SET name = 'Trek' WHERE id = ${ledger.spaceId}`],
          ["accounting.ledgers", sql`UPDATE accounting.ledgers SET status = 'closed' WHERE id = ${ledger.id}`],
          ["accounting.drafts", sql`UPDATE accounting.drafts SET status = 'withdrawn', decided_at = now() WHERE id = ${draftId}`],
        ] as const
        for (const [table, change] of changes) {
          for (const attempt of [
            Effect.andThen(sql`SELECT set_config('egre.command_id', ${earlier.commandId}, true)`, change),
            Effect.andThen(logCommand(rawId(), "{read}"), change),
          ]) {
            assert.deepStrictEqual(yield* refusal(attempt), { code: "23514", constraint: "row_changes_command" }, table)
          }
          const commandId = rawId()
          yield* sql.withTransaction(Effect.andThen(logCommand(commandId, "{admin}"), change))
          const logged = yield* sql<{ tableName: string; op: string; spaceId: string }>`
            SELECT table_name, op, space_id FROM row_changes WHERE command_id = ${commandId}`
          assert.deepStrictEqual(logged.map((row) => ({ ...row })), [
            { tableName: table, op: "UPDATE", spaceId: ledger.spaceId },
          ])
        }
      }))

    it.effect("a snapshot is refused at commit under a command not logged in its transaction", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const ledger = yield* makeLedger()
        const earlier = yield* append(ledger.id, spend(100))
        const share = sql`
          INSERT INTO accounting.snapshots (id, ledger_id, kind, viewer, last_seq, data)
          VALUES (${rawId()}, ${ledger.id}, 'statement', 'full', 1, '{}')`
        assert.deepStrictEqual(
          yield* refusal(Effect.andThen(sql`SELECT set_config('egre.command_id', ${earlier.commandId}, true)`, share)),
          { code: "23514", constraint: "snapshots_command" },
        )
        yield* sql.withTransaction(Effect.andThen(logCommand(rawId(), "{read}"), share))
      }))
  })
})
