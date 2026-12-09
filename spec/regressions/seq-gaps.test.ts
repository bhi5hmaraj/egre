// Invariant 3, D3, docs/accounting.md "Tables": entry numbers in a ledger have
// no gaps, and the database keeps them so. egre_app holds UPDATE on
// ledgers.next_seq, the audit trigger leaves next_seq out, and nothing ties
// entries.seq to next_seq. So one statement, outside any command and with no
// row_changes row, makes the next entry number 11 in a ledger with 1 entry.
import { Books } from "@egre/accounting"
import { accountingTestDatabase } from "@egre/accounting/testing"
import { PgTestServer } from "@egre/db/testing"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"
import { append, makeLedger, rawCommand, rawEntry, rawId, spend } from "../guards/fixtures.ts"

layer(PgTestServer.layer)("regression: gaps in entry numbers", (it) => {
  it.layer(accountingTestDatabase, { buildPerTest: true })((it) => {
    it.effect("egre_app cannot move next_seq forward to leave a gap", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const ledger = yield* makeLedger()
        yield* append(ledger.id, spend(100))
        yield* sql`UPDATE accounting.ledgers SET next_seq = next_seq + 9 WHERE id = ${ledger.id}`.pipe(Effect.ignore)
        yield* append(ledger.id, spend(200))
        const books = yield* Books
        assert.deepStrictEqual((yield* books.list(ledger.id)).map((e) => e.seq), [1, 2])
      }))

    it.effect("the database refuses an entry whose number leaves a gap", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const ledger = yield* makeLedger()
        yield* append(ledger.id, spend(100))
        const outcome = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* rawCommand(rawId())
              yield* rawEntry({ id: rawId(), ledgerId: ledger.id, seq: 5, amounts: [5, -5] })
            }),
          )
          .pipe(Effect.exit)
        assert.strictEqual(outcome._tag, "Failure", "entry 5 after entry 1 must be refused")
      }))
  })
})
