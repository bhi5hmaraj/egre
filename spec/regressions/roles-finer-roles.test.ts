// Authz.roles feeds the command log (D50: "Each row stores the actor's roles
// in that ledger when the command ran"). A user who may record money or
// approve expenses through a model role (treasurer, organizer, auditor, org
// finance) is reported as holding no role at all.
import { AccountingObj, accountingRoles, AccountingTuples } from "@egre/accounting"
import { Authz, Grantee, heldRolesWith, Tuples } from "@egre/authz"
import { OpenFgaTest } from "@egre/authz/testing"
import { LedgerId, SpaceId, UserId } from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"

const ledger = LedgerId.make("00000000-0000-4000-8000-000000000201")
const space = SpaceId.make("00000000-0000-4000-8000-000000000211")
const heldRoles = heldRolesWith(accountingRoles)

layer(OpenFgaTest.container, { timeout: "2 minutes" })("Authz.roles reports every role that grants a write", (it) => {
  it.layer(Authz.layerTest, { buildPerTest: true })((it) => {
    it.effect("a treasurer who can record money has a role in the log", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        const asha = UserId.make("asha")
        yield* authz.write([
          ...AccountingTuples.ledgerInSpace(ledger, space),
          ...AccountingTuples.ledgerRole(ledger, "treasurer", Grantee.user(asha)),
        ])
        assert.isTrue(yield* authz.check(asha, "can_record_money", AccountingObj.ledger(ledger)))
        assert.notDeepEqual(yield* authz.roles(asha, space, heldRoles), [])
      }))

    it.effect("an organizer who can approve and reverse has a role in the log", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        const dev = UserId.make("dev")
        yield* authz.write([...AccountingTuples.ledgerInSpace(ledger, space), ...Tuples.spaceRole(space, "organizer", Grantee.user(dev))])
        assert.isTrue(yield* authz.check(dev, "can_approve_expense", AccountingObj.ledger(ledger)))
        assert.notDeepEqual(yield* authz.roles(dev, space, heldRoles), [])
      }))
  })
})
