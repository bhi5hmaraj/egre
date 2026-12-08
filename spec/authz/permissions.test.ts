// Permission scenarios against a real OpenFGA, through the Authz service.
// They mirror the important cases of authz/model.fga.yaml, but write their
// tuples with the typed helpers the app uses.
import { appRolesOf, Authz, Grantee, Obj, Tuples, VisibilityPolicy } from "@egre/authz"
import { OpenFgaTest } from "@egre/authz/testing"
import { Forbidden, type LedgerId, type UserId } from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { DateTime, Effect } from "effect"
import { TestClock } from "effect/testing"
import { bankImport, entries, ledgers, members, org, receipt, users } from "./fixtures.ts"

const { tara, kiran, asha, dev, ravi, meera, lena, priya, sponsor, stranger, bob, alice } = users
const { coorg, hampi, flat } = ledgers

// Assert many relations of one user on one ledger at once.
const expectOn = Effect.fnUntraced(function* (
  user: UserId,
  ledger: LedgerId,
  expected: Partial<Record<Parameters<Authz["Service"]["check"]>[1] & string, boolean>>,
) {
  const authz = yield* Authz
  for (const [relation, want] of Object.entries(expected)) {
    const got = yield* authz.check(user, relation as never, Obj.ledger(ledger))
    assert.strictEqual(got, want, `${user} ${relation} ledger:${ledger}`)
  }
})

// The Coorg retreat of model.fga.yaml: an event in the sangha org.
const seedCoorg = Effect.gen(function* () {
  const authz = yield* Authz
  yield* authz.write([
    ...Tuples.orgRole(org, "owner", tara),
    ...Tuples.orgRole(org, "finance", kiran),
    ...Tuples.ledgerInOrg(coorg, org),
    ...Tuples.ledgerRole(coorg, "treasurer", Grantee.user(asha)),
    ...Tuples.ledgerRole(coorg, "organizer", Grantee.user(dev)),
    ...Tuples.visibility(coorg, VisibilityPolicy.event),
  ])
  for (const u of [asha, dev]) yield* authz.grantRole(coorg, "participant", Grantee.user(u))
  yield* authz.addMember(coorg, members.coorgRavi)
  yield* authz.claimMember(members.coorgRavi, ravi)
  yield* authz.addMember(coorg, members.coorgMeera)
  yield* authz.claimMember(members.coorgMeera, meera)
  // The homestay is spending; Ravi's ticket and Meera's contribution are
  // between the ledger and one member.
  yield* authz.recordEntry({ id: entries.coorgHomestay, ledgerId: coorg, spending: true, parties: [] })
  yield* authz.recordEntry({
    id: entries.coorgRaviTicket,
    ledgerId: coorg,
    spending: false,
    parties: [members.coorgRavi],
  })
  yield* authz.recordEntry({
    id: entries.coorgMeeraContribution,
    ledgerId: coorg,
    spending: false,
    parties: [members.coorgMeera],
  })
})

layer(OpenFgaTest.container, { timeout: "2 minutes" })("permissions", (it) => {
  it.layer(Authz.layerTest, { buildPerTest: true })((it) => {
    it.effect("owners, admins and participants (D46)", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        yield* authz.grantRole(hampi, "owner", Grantee.user(meera))
        yield* authz.grantRole(hampi, "admin", Grantee.user(dev))
        yield* authz.grantRole(hampi, "participant", Grantee.user(asha))
        yield* authz.setVisibility(hampi, VisibilityPolicy.event)

        yield* expectOn(meera, hampi, {
          can_manage_roles: true,
          can_change_visibility: true,
          can_close: true,
          can_record_money: true,
          can_approve_expense: true,
          can_view_member_detail: true,
        })
        yield* expectOn(dev, hampi, {
          can_record_money: true,
          can_approve_expense: true,
          can_manage_members: true,
          can_issue_receipt: true,
          can_view_member_detail: true,
          can_export_full: true,
          can_manage_roles: false,
          can_close: false,
        })
        yield* expectOn(asha, hampi, {
          can_view_summary: true,
          can_view_expenses: true,
          can_submit_expense: true,
          can_view_member_detail: false,
          can_approve_expense: false,
          can_record_money: false,
          can_manage_members: false,
          can_export_full: false,
        })
        yield* expectOn(stranger, hampi, { can_view_summary: false, can_submit_expense: false })

        // The command log records every ledger role held (D50); the app
        // shows its three (D46).
        assert.deepStrictEqual(yield* authz.roles(meera, hampi), ["owner", "organizer", "treasurer"])
        assert.deepStrictEqual(yield* authz.roles(dev, hampi), ["organizer", "treasurer"])
        assert.deepStrictEqual(yield* authz.roles(asha, hampi), ["participant"])
        assert.deepStrictEqual(yield* authz.roles(stranger, hampi), [])
        assert.deepStrictEqual(appRolesOf(yield* authz.roles(meera, hampi)), ["owner"])
        assert.deepStrictEqual(appRolesOf(yield* authz.roles(dev, hampi)), ["admin"])
        assert.deepStrictEqual(appRolesOf(yield* authz.roles(asha, hampi)), ["participant"])
        assert.deepStrictEqual(appRolesOf(yield* authz.roles(stranger, hampi)), [])
      }))

    it.effect("org roles reach the org's ledgers", () =>
      Effect.gen(function* () {
        yield* seedCoorg
        yield* expectOn(tara, coorg, { owner: true, can_manage_roles: true, can_close: true, can_view_member_detail: true })
        yield* expectOn(kiran, coorg, {
          auditor: true,
          can_view_member_detail: true,
          can_export_full: true,
          can_record_money: false,
          can_approve_expense: false,
        })
        // Org roles do not reach a ledger outside the org.
        yield* expectOn(tara, flat, { owner: false, can_view_summary: false })
        // The roles an org role gives are the actor's roles in the ledger (D50).
        const authz = yield* Authz
        assert.deepStrictEqual(yield* authz.roles(tara, coorg), ["owner", "organizer", "treasurer", "auditor"])
        assert.deepStrictEqual(yield* authz.roles(kiran, coorg), ["auditor"])
        assert.deepStrictEqual(yield* authz.roles(tara, flat), [])
      }))

    it.effect("an organizer approves expenses but does not see member detail until the owner allows it", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        yield* seedCoorg
        yield* expectOn(dev, coorg, {
          can_approve_expense: true,
          can_manage_members: true,
          can_view_member_detail: false,
          can_record_money: false,
          can_manage_roles: false,
        })
        yield* authz.setVisibility(coorg, ["organizers_see_member_detail"])
        yield* expectOn(dev, coorg, { can_view_member_detail: true })
        yield* expectOn(ravi, coorg, { can_view_member_detail: false })
        yield* authz.clearVisibility(coorg, ["organizers_see_member_detail"])
        yield* expectOn(dev, coorg, { can_view_member_detail: false })
      }))

    it.effect("the summary is public only when the owner makes it public, and shows nothing more", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        yield* seedCoorg
        yield* expectOn(stranger, coorg, { can_view_summary: false })
        yield* authz.setVisibility(coorg, ["public_summary"])
        yield* expectOn(stranger, coorg, { can_view_summary: true, can_view_expenses: false })
      }))

    it.effect("in a group, members see each other's detail", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        yield* authz.grantRole(flat, "owner", Grantee.user(bob))
        yield* authz.grantRole(flat, "participant", Grantee.user(bob))
        yield* authz.grantRole(flat, "participant", Grantee.user(alice))
        yield* authz.setVisibility(flat, VisibilityPolicy.group)
        yield* authz.write(Tuples.entry({ id: entries.coorgLenaShare, ledgerId: flat, spending: false, parties: [] }))
        yield* authz.write(Tuples.party(entries.coorgLenaShare, Grantee.user(bob)))

        yield* expectOn(alice, flat, { can_view_member_detail: true, can_export_full: true, can_record_money: false })
        assert.isTrue(yield* authz.check(alice, "can_view", Obj.entry(entries.coorgLenaShare)))
        assert.isTrue(yield* authz.check(alice, "can_view_all_parties", Obj.entry(entries.coorgLenaShare)))
        yield* expectOn(tara, flat, { can_view_summary: false })
      }))

    it.effect("roles depend on the ledger, and one person can hold several in one ledger (D50)", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        yield* seedCoorg
        yield* authz.grantRole(hampi, "owner", Grantee.user(meera))
        yield* authz.write(Tuples.ledgerRole(hampi, "treasurer", Grantee.user(meera)))
        yield* authz.grantRole(hampi, "participant", Grantee.user(asha))
        yield* authz.setVisibility(hampi, VisibilityPolicy.event)

        yield* expectOn(asha, coorg, { treasurer: true, participant: true, can_record_money: true, can_view_member_detail: true })
        yield* expectOn(asha, hampi, {
          treasurer: false,
          participant: true,
          can_record_money: false,
          can_view_expenses: true,
          can_view_member_detail: false,
        })
        yield* expectOn(meera, hampi, { owner: true, can_record_money: true, can_manage_roles: true })
        yield* expectOn(meera, coorg, { participant: true, can_record_money: false, can_view_member_detail: false })

        // The roles the command log records, and the app roles they amount to.
        assert.deepStrictEqual(yield* authz.roles(meera, hampi), ["owner", "organizer", "treasurer"])
        assert.deepStrictEqual(yield* authz.roles(meera, coorg), ["participant"])
        assert.deepStrictEqual(yield* authz.roles(asha, hampi), ["participant"])
        assert.deepStrictEqual(yield* authz.roles(asha, coorg), ["treasurer", "participant"])
        assert.deepStrictEqual(appRolesOf(yield* authz.roles(meera, hampi)), ["owner"])
        assert.deepStrictEqual(appRolesOf(yield* authz.roles(meera, coorg)), ["participant"])
        assert.deepStrictEqual(appRolesOf(yield* authz.roles(asha, hampi)), ["participant"])

        const ledgersAshaSubmitsTo = yield* authz.listObjects(asha, "can_submit_expense", "ledger")
        assert.sameMembers(ledgersAshaSubmitsTo.map((o) => o.id), [coorg, hampi])
        const ledgersAshaRecordsIn = yield* authz.listObjects(asha, "can_record_money", "ledger")
        assert.deepStrictEqual(ledgersAshaRecordsIn, [Obj.ledger(coorg)])
      }))

    it.effect("participants see spending entries and their own entries, not other people's", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        yield* seedCoorg
        const can = (user: UserId, relation: "can_view" | "can_view_all_parties" | "can_reverse", entry: typeof entries.coorgHomestay) =>
          authz.check(user, relation, Obj.entry(entry))

        assert.isTrue(yield* can(ravi, "can_view", entries.coorgHomestay))
        assert.isFalse(yield* can(ravi, "can_view_all_parties", entries.coorgHomestay))
        assert.isTrue(yield* can(ravi, "can_view", entries.coorgRaviTicket))
        assert.isFalse(yield* can(ravi, "can_view", entries.coorgMeeraContribution))
        assert.isTrue(yield* can(meera, "can_view", entries.coorgMeeraContribution))
        assert.isFalse(yield* can(dev, "can_view", entries.coorgMeeraContribution))
        assert.isTrue(yield* can(asha, "can_view", entries.coorgMeeraContribution))
        assert.isTrue(yield* can(asha, "can_view_all_parties", entries.coorgMeeraContribution))
        assert.isTrue(yield* can(dev, "can_reverse", entries.coorgHomestay))
        assert.isFalse(yield* can(ravi, "can_reverse", entries.coorgHomestay))
      }))

    it.effect("a member's entries become the person's once the member is claimed (D47)", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        yield* seedCoorg
        // Lena and Priya are members before they have accounts.
        yield* authz.addMember(coorg, members.coorgLena)
        yield* authz.addMember(coorg, members.coorgPriya)
        yield* authz.recordEntry({ id: entries.coorgLenaShare, ledgerId: coorg, spending: false, parties: [members.coorgLena] })
        yield* authz.recordEntry({ id: entries.coorgPriyaShare, ledgerId: coorg, spending: false, parties: [members.coorgPriya] })

        yield* expectOn(lena, coorg, { participant: false, can_view_summary: false })
        assert.isFalse(yield* authz.check(lena, "can_view", Obj.entry(entries.coorgLenaShare)))

        // Lena claims her invite: one tuple.
        yield* authz.claimMember(members.coorgLena, lena)

        yield* expectOn(lena, coorg, { participant: true, can_view_expenses: true, can_view_member_detail: false })
        assert.isTrue(yield* authz.check(lena, "can_view", Obj.entry(entries.coorgLenaShare)))
        assert.isFalse(yield* authz.check(lena, "can_view_all_parties", Obj.entry(entries.coorgLenaShare)))
        assert.isTrue(yield* authz.check(lena, "can_view", Obj.entry(entries.coorgHomestay)))
        assert.isFalse(yield* authz.check(lena, "can_view", Obj.entry(entries.coorgPriyaShare)))

        // Priya has not claimed hers.
        yield* expectOn(priya, coorg, { participant: false, can_view_summary: false })
        assert.isFalse(yield* authz.check(priya, "can_view", Obj.entry(entries.coorgPriyaShare)))
        assert.isTrue(yield* authz.check(asha, "can_view", Obj.entry(entries.coorgPriyaShare)))
        assert.isTrue(yield* authz.check(asha, "can_view_all_parties", Obj.entry(entries.coorgPriyaShare)))
      }))

    it.effect("receipts and bank imports", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        yield* seedCoorg
        yield* authz.write(Tuples.receipt({ id: receipt, ledgerId: coorg, recipient: members.coorgMeera }))
        yield* authz.write(Tuples.bankImport({ id: bankImport, ledgerId: coorg, uploader: asha }))

        const r = Obj.receipt(receipt)
        assert.isTrue(yield* authz.check(meera, "can_view", r))
        assert.isFalse(yield* authz.check(meera, "can_void", r))
        assert.isFalse(yield* authz.check(ravi, "can_view", r))
        assert.isTrue(yield* authz.check(asha, "can_void", r))

        const b = Obj.bankImport(bankImport)
        assert.isTrue(yield* authz.check(asha, "can_review", b))
        assert.isFalse(yield* authz.check(dev, "can_view", b))
        assert.isTrue(yield* authz.check(kiran, "can_view", b))
        assert.isFalse(yield* authz.check(kiran, "can_review", b))
      }))

    it.effect("an auditor's access ends when it expires", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        yield* seedCoorg
        yield* authz.write(Tuples.auditor(coorg, sponsor, DateTime.makeUnsafe("2027-03-01T00:00:00Z")))

        yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2027-02-10T00:00:00Z")))
        yield* expectOn(sponsor, coorg, { can_view_member_detail: true, can_view_expenses: true, can_record_money: false })
        assert.deepStrictEqual(yield* authz.roles(sponsor, coorg), ["auditor"])

        yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2027-03-02T00:00:00Z")))
        yield* expectOn(sponsor, coorg, { can_view_member_detail: false, can_view_expenses: false })
        assert.deepStrictEqual(yield* authz.roles(sponsor, coorg), [])
      }))

    it.effect("require fails with Forbidden when the answer is no", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        yield* seedCoorg
        yield* authz.require(asha, "can_record_money", Obj.ledger(coorg))

        const error = yield* Effect.flip(authz.require(ravi, "can_record_money", Obj.ledger(coorg)))
        assert.instanceOf(error, Forbidden)
        assert.strictEqual(error._tag, "Forbidden")
        assert.strictEqual(error.action, "can_record_money")
        assert.strictEqual(error.object, `ledger:${coorg}`)

        const onEntry = yield* Effect.flip(authz.require(dev, "can_view", Obj.entry(entries.coorgMeeraContribution)))
        assert.strictEqual(onEntry.object, `entry:${entries.coorgMeeraContribution}`)

        // A caller recovers by tag.
        const recovered = yield* authz.require(stranger, "can_view_summary", Obj.ledger(coorg)).pipe(
          Effect.as("allowed"),
          Effect.catchTag("Forbidden", () => Effect.succeed("forbidden")),
        )
        assert.strictEqual(recovered, "forbidden")
      }))

    it.effect("a revoked role loses its access", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        yield* seedCoorg
        yield* authz.grantRole(coorg, "admin", Grantee.user(meera))
        yield* expectOn(meera, coorg, { can_record_money: true, can_approve_expense: true, can_view_member_detail: true })
        assert.deepStrictEqual(yield* authz.roles(meera, coorg), ["organizer", "treasurer", "participant"])
        assert.deepStrictEqual(appRolesOf(yield* authz.roles(meera, coorg)), ["admin", "participant"])

        yield* authz.revokeRole(coorg, "admin", Grantee.user(meera))
        yield* expectOn(meera, coorg, {
          can_record_money: false,
          can_approve_expense: false,
          can_view_member_detail: false,
          can_view_expenses: true,
        })
        assert.deepStrictEqual(yield* authz.roles(meera, coorg), ["participant"])
        assert.deepStrictEqual(appRolesOf(yield* authz.roles(meera, coorg)), ["participant"])

        // A participant who is removed sees nothing, and loses the entries
        // that are not their own.
        yield* authz.revokeRole(coorg, "participant", Grantee.member(members.coorgMeera))
        yield* expectOn(meera, coorg, { participant: false, can_view_summary: false, can_submit_expense: false })
        assert.isFalse(yield* authz.check(meera, "can_view", Obj.entry(entries.coorgHomestay)))
        // A party to an entry still sees that entry (docs/authz.md: their own detail).
        assert.isTrue(yield* authz.check(meera, "can_view", Obj.entry(entries.coorgMeeraContribution)))

        const error = yield* Effect.flip(authz.require(meera, "can_submit_expense", Obj.ledger(coorg)))
        assert.strictEqual(error._tag, "Forbidden")
      }))

    it.effect("contextual tuples count for one check only", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        yield* seedCoorg
        const extra = Tuples.ledgerRole(coorg, "treasurer", Grantee.user(ravi))
        assert.isTrue(yield* authz.check(ravi, "can_record_money", Obj.ledger(coorg), { contextualTuples: extra }))
        assert.isFalse(yield* authz.check(ravi, "can_record_money", Obj.ledger(coorg)))
      }))
  })
})
