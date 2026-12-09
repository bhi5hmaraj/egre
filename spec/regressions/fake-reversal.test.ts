// D3, D40, docs/accounting.md: a reversal is "the same postings negated", and
// an entry is reversed at most once. Books.append accepts kind "reversal" with
// any balanced postings. The target then counts as reversed (a real
// Books.reverse fails with Conflict) while its money stays in the balances.
import { Books, ReversalInput } from "@egre/accounting"
import { accountingTestDatabase } from "@egre/accounting/testing"
import { asCommand, PgTestServer } from "@egre/db/testing"
import { CalendarDate } from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { append, makeLedger, newEntry, posting, spend } from "../guards/fixtures.ts"

layer(PgTestServer.layer)("regression: a reversal that does not reverse", (it) => {
  it.layer(accountingTestDatabase, { buildPerTest: true })((it) => {
    it.effect("Books.append refuses a reversal whose postings are not the target's negated", () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger()
        const target = yield* append(ledger.id, spend(10_000))
        const fake = yield* append(
          ledger.id,
          newEntry([posting("Expenses:Food", 1), posting("Assets:Custody:asha", -1)], {
            kind: "reversal",
            reversesId: target.id,
            reason: "typo",
          }),
        ).pipe(Effect.exit)
        assert.strictEqual(fake._tag, "Failure", "a reversal that does not negate its target must be refused")

        // The target can still be reversed for real, and then nets to zero.
        yield* asCommand(
          Effect.gen(function* () {
            const books = yield* Books
            return yield* books.reverse(
              ledger.id,
              target.id,
              new ReversalInput({ date: CalendarDate.make("2026-01-11"), reason: "wrong", source: "manual", sourceRef: null }),
            )
          }),
          { spaceId: ledger.spaceId },
        )
        const books = yield* Books
        assert.isTrue((yield* books.accountBalances(ledger.id)).every((b) => b.amount === 0))
      }))
  })
})
