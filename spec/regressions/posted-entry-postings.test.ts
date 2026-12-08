// Invariant 2, D3, D41: a posted entry never changes. The deferred balance
// trigger refuses one posting added later (spec/guards/balance.test.ts), but
// a balanced pair added later to an old entry commits: it moves money between
// accounts in history, outside any command, with no audit row.
import { Books } from "@egre/accounting"
import { accountingTestDatabase } from "@egre/accounting/testing"
import { PgTestServer } from "@egre/db/testing"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"
import { append, makeLedger, makeMember, newEntry, posting } from "../guards/fixtures.ts"

layer(PgTestServer.layer)("regression: postings added to a posted entry", (it) => {
  it.layer(accountingTestDatabase, { buildPerTest: true })((it) => {
    it.effect("egre_app cannot add a balanced pair of postings to a committed entry", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const books = yield* Books
        const ledger = yield* makeLedger()
        const asha = yield* makeMember(ledger.spaceId, "asha")
        const ravi = yield* makeMember(ledger.spaceId, "ravi")
        const entry = yield* append(
          ledger.id,
          newEntry([posting("Expenses:Food", 500), posting("Assets:Members:asha", -500, asha.id)]),
        )
        const before = yield* books.memberBalances(ledger.id)

        // No command, no set_config: a plain transaction as egre_app.
        const outcome = yield* sql
          .withTransaction(
            sql`INSERT INTO accounting.postings (entry_id, ledger_id, position, account, amount, member_id)
                VALUES (${entry.id}, ${ledger.id}, 2, 'Assets:Members:asha', 400, ${asha.id}),
                       (${entry.id}, ${ledger.id}, 3, 'Assets:Members:ravi', -400, ${ravi.id})`,
          )
          .pipe(Effect.exit)

        assert.strictEqual(outcome._tag, "Failure", "adding postings to a posted entry must be refused")
        assert.strictEqual((yield* books.get(ledger.id, entry.id)).postings.length, 2)
        assert.deepStrictEqual(yield* books.memberBalances(ledger.id), before)
      }))
  })
})
