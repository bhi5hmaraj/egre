// D54, D61: Books.append checks an entry with its own validate(), a weaker
// copy of the ledger core's validateEntry. Two results:
// - a member-account posting with the wrong member, or with none, is stored,
//   and member balances no longer match the Assets:Members:<handle> accounts;
// - the sum is a float reduce, so seven safe amounts that sum to 1 pass as 0;
//   the deferred trigger then refuses them at commit and the caller gets a
//   defect instead of Unbalanced.
import { Books } from "@egre/accounting"
import { accountingTestDatabase } from "@egre/accounting/testing"
import { PgTestServer } from "@egre/db/testing"
import { assert, layer } from "@effect/vitest"
import { Effect, Exit } from "effect"
import { append, makeLedger, makeMember, newEntry, posting } from "../guards/fixtures.ts"

layer(PgTestServer.layer)("regression: Books.append validation", (it) => {
  it.layer(accountingTestDatabase, { buildPerTest: true })((it) => {
    it.effect("a posting on Assets:Members:asha must carry asha's member id", () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger()
        yield* makeMember(ledger.spaceId, "asha")
        const ravi = yield* makeMember(ledger.spaceId, "ravi")
        const outcome = yield* append(
          ledger.id,
          newEntry([posting("Assets:Members:asha", 500, ravi.id), posting("Assets:Members:ravi", -500, null)]),
        ).pipe(Effect.exit)
        assert.isTrue(
          Exit.isFailure(outcome) && outcome.cause.reasons.some((r) => r._tag === "Fail" && r.error._tag === "InvalidEntry"),
          "expected InvalidEntry",
        )
        const books = yield* Books
        assert.deepStrictEqual(yield* books.memberBalances(ledger.id), [])
      }))

    it.effect("postings that sum to 1 near 2^53 fail with Unbalanced, not a defect", () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger()
        const M = Number.MAX_SAFE_INTEGER
        const outcome = yield* append(
          ledger.id,
          newEntry([
            posting("Expenses:Food", M),
            posting("Expenses:Food", M),
            posting("Expenses:Food", 1),
            posting("Expenses:Food", 1),
            posting("Assets:Custody:asha", -M),
            posting("Assets:Custody:asha", -M),
            posting("Assets:Custody:asha", -1),
          ]),
        ).pipe(Effect.exit)
        assert.isTrue(
          Exit.isFailure(outcome) &&
            outcome.cause.reasons.some(
              (r) => r._tag === "Fail" && (r.error._tag === "Unbalanced" || r.error._tag === "InvalidEntry"),
            ),
          `expected a typed Unbalanced or InvalidEntry, got ${Exit.isFailure(outcome) ? String(outcome.cause).slice(0, 200) : "success"}`,
        )
      }))
  })
})
