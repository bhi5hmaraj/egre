// D16: "The owner can reduce this to totals by category", and D6: "The owner
// can widen or narrow this for each ledger". The model allows
// `ledger#participant` as summary_viewer, but no VisibilityGrant writes it,
// so the only way to give participants the summary without the expense
// lines is to make the summary public to everyone.
import { AccountingObj, AccountingTuples, clearVisibility, setVisibility, VisibilityGrant } from "@egre/accounting"
import { Authz, Grantee } from "@egre/authz"
import { OpenFgaTest } from "@egre/authz/testing"
import { LedgerId, SpaceId, UserId } from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"

const ledger = LedgerId.make("00000000-0000-4000-8000-000000000201")
const space = SpaceId.make("00000000-0000-4000-8000-000000000211")
const ravi = UserId.make("ravi")
const stranger = UserId.make("stranger")

layer(OpenFgaTest.container, { timeout: "2 minutes" })("visibility: totals only for participants", (it) => {
  it.layer(Authz.layerTest, { buildPerTest: true })((it) => {
    it.effect("some set of grants shows participants the summary but not expenses, and strangers nothing", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        const all = VisibilityGrant.literals
        yield* authz.write(AccountingTuples.ledgerInSpace(ledger, space))
        yield* authz.grantRole(space, "participant", Grantee.user(ravi))
        const found: Array<ReadonlyArray<string>> = []
        for (let mask = 0; mask < 1 << all.length; mask++) {
          const grants = all.filter((_, i) => (mask & (1 << i)) !== 0)
          yield* clearVisibility(ledger, all)
          yield* setVisibility(ledger, grants)
          const summary = yield* authz.check(ravi, "can_view_summary", AccountingObj.ledger(ledger))
          const expenses = yield* authz.check(ravi, "can_view_expenses", AccountingObj.ledger(ledger))
          const leaked = yield* authz.check(stranger, "can_view_summary", AccountingObj.ledger(ledger))
          if (summary && !expenses && !leaked) found.push(grants)
        }
        assert.isAbove(found.length, 0, "no VisibilityGrant set gives participants totals only")
      }))
  })
})
