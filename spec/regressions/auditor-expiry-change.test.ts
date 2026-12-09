// An owner must be able to put an end date on an auditor's access, or move
// it (docs/authz.md: "Access can expire on a date"; D7). Today a second
// `before_expiry` write over an existing auditor tuple is a defect, and the
// old grant stays in force.
import { AccountingObj, AccountingTuples } from "@egre/accounting"
import { Authz, Grantee, Tuples } from "@egre/authz"
import { OpenFgaTest } from "@egre/authz/testing"
import { LedgerId, SpaceId, UserId } from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { DateTime, Effect, Exit } from "effect"
import { TestClock } from "effect/testing"

const ledger = LedgerId.make("00000000-0000-4000-8000-000000000201")
const space = SpaceId.make("00000000-0000-4000-8000-000000000211")
const sponsor = UserId.make("sponsor")
const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

layer(OpenFgaTest.container, { timeout: "2 minutes" })("auditor expiry can be set and changed", (it) => {
  it.layer(Authz.layerTest, { buildPerTest: true })((it) => {
    it.effect("an open-ended auditor given an end date loses access after it", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        yield* at("2027-01-01T00:00:00Z")
        yield* authz.write(AccountingTuples.auditor(ledger, sponsor))
        const exit = yield* authz.write(AccountingTuples.auditor(ledger, sponsor, DateTime.makeUnsafe("2027-02-01T00:00:00Z"))).pipe(
          Effect.exit,
        )
        assert.isTrue(Exit.isSuccess(exit), `setting an end date failed: ${String(exit)}`)
        yield* at("2027-03-01T00:00:00Z")
        assert.isFalse(yield* authz.check(sponsor, "can_view_member_detail", AccountingObj.ledger(ledger)))
      }))

    it.effect("an auditor's end date can be moved later", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        yield* at("2027-01-01T00:00:00Z")
        yield* authz.write(AccountingTuples.auditor(ledger, sponsor, DateTime.makeUnsafe("2027-02-01T00:00:00Z")))
        const exit = yield* authz.write(AccountingTuples.auditor(ledger, sponsor, DateTime.makeUnsafe("2027-06-01T00:00:00Z"))).pipe(
          Effect.exit,
        )
        assert.isTrue(Exit.isSuccess(exit), `moving the end date failed: ${String(exit)}`)
        yield* at("2027-03-01T00:00:00Z")
        assert.isTrue(yield* authz.check(sponsor, "can_view_member_detail", AccountingObj.ledger(ledger)))
      }))

    it.effect("replacing a tuple with apply behaves the same at 1 tuple and at 121", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        const old = AccountingTuples.auditor(ledger, sponsor)
        const next = AccountingTuples.auditor(ledger, sponsor, DateTime.makeUnsafe("2027-02-01T00:00:00Z"))
        const filler = Array.from({ length: 120 }, (_, i) =>
          Tuples.role(space, "participant", Grantee.user(UserId.make(`p${i}`)))).flat()
        yield* authz.write(old)
        const large = yield* authz.apply({ deletes: old, writes: [...next, ...filler] }).pipe(Effect.exit)
        yield* authz.delete([...next, ...filler])
        yield* authz.write(old)
        const small = yield* authz.apply({ deletes: old, writes: next }).pipe(Effect.exit)
        assert.strictEqual(Exit.isSuccess(small), Exit.isSuccess(large), `small: ${String(small)}; large: ${String(large)}`)
      }))
  })
})
