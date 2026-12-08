// D36, D38, D40, D41: the audit trail says who did what and when, and "a bug
// or a compromised app server cannot rewrite history". egre_app chooses the
// audit metadata itself:
// - row_changes takes egre.command_id from set_config, with no check that such
//   a command exists, so a change outside any command no longer "stands out";
// - an entry may name any earlier command (the FK only needs the row to
//   exist), with a backdated created_at, and no new command_log row;
// - command_log.recorded_at and txid accept caller values, so a new row can
//   sort into the past.
import { accountingTestDatabase } from "@egre/accounting/testing"
import { PgTestServer } from "@egre/db/testing"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"
import { append, makeLedger, makeMember, spend } from "../guards/fixtures.ts"

const ghost = "00000000-0000-7000-8000-00000000dead"

layer(PgTestServer.layer)("regression: audit attribution chosen by egre_app", (it) => {
  it.layer(accountingTestDatabase, { buildPerTest: true })((it) => {
    it.effect("a row change cannot name a command that has no log row", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const ledger = yield* makeLedger()
        const asha = yield* makeMember(ledger.spaceId, "asha")
        const outcome = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* sql`SELECT set_config('egre.command_id', ${ghost}, true)`
              yield* sql`UPDATE members SET display_name = 'Mallory' WHERE id = ${asha.id}`
            }),
          )
          .pipe(Effect.exit)
        const orphans = yield* sql<{ n: number }>`
          SELECT count(*)::int AS n FROM row_changes rc
          WHERE rc.command_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM command_log c WHERE c.id = rc.command_id)`
        assert.strictEqual(orphans[0]!.n, 0, `row_changes names a command with no log row (commit: ${outcome._tag})`)
      }))

    it.effect("a new entry cannot be filed under an earlier command, backdated", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const ledger = yield* makeLedger()
        const first = yield* append(ledger.id, spend(100))
        const entryId = "00000000-0000-7000-8000-0000000000f2"
        const outcome = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* sql`UPDATE accounting.ledgers SET next_seq = next_seq + 1 WHERE id = ${ledger.id}`
              yield* sql`
                INSERT INTO accounting.entries (id, ledger_id, seq, date, kind, payee, source, command_id, created_at)
                VALUES (${entryId}, ${ledger.id}, 2, '2026-01-10', 'spend', 'X', 'manual', ${first.commandId}, '2025-01-01')`
              yield* sql`
                INSERT INTO accounting.postings (entry_id, ledger_id, position, account, amount)
                VALUES (${entryId}, ${ledger.id}, 0, 'Expenses:Food', 7), (${entryId}, ${ledger.id}, 1, 'Assets:Custody:asha', -7)`
            }),
          )
          .pipe(Effect.exit)
        assert.strictEqual(outcome._tag, "Failure", "an entry must belong to the command of its own transaction")
      }))

    it.effect("a command log row cannot be backdated", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const ledger = yield* makeLedger()
        const id = "00000000-0000-7000-8000-0000000000f1"
        yield* sql`
          INSERT INTO command_log (id, name, space_id, actor, input, effects, status, started_at, finished_at, recorded_at, txid)
          VALUES (${id}, 'entry.record', ${ledger.spaceId}, '{"_tag":"user","userId":"meera"}'::jsonb, '{}'::jsonb,
                  '{post}', 'succeeded', '2025-01-01', '2025-01-01', '2025-01-01', 1)`.pipe(Effect.ignore)
        const rows = yield* sql<{ recordedAt: Date; txid: bigint }>`SELECT recorded_at, txid FROM command_log WHERE id = ${id}`
        for (const row of rows) {
          assert.notStrictEqual(row.recordedAt.getUTCFullYear(), 2025, "recorded_at is the database's clock")
          assert.notStrictEqual(String(row.txid), "1", "txid is the real transaction id")
        }
      }))
  })
})
