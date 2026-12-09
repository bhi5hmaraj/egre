// Permission scenarios against a real OpenFGA, through the Authz service.
// They mirror the important cases of fga.tests.yaml, but write their tuples
// with the typed helpers the app uses.
import {
  AccountingObj,
  AccountingRelations,
  accountingRoles,
  AccountingTuples,
  appRolesOf,
  clearVisibility,
  recordEntry,
  setVisibility,
  VisibilityPolicy,
} from "@egre/accounting"
import { Authz, CoreRelations, Grantee, heldRolesWith, Obj, Tuples } from "@egre/authz"
import { OpenFgaTest } from "@egre/authz/testing"
import { Forbidden, type LedgerId, type SpaceId, type UserId } from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { DateTime, Effect } from "effect"
import { TestClock } from "effect/testing"
import { bankImport, entries, ledgers, members, org, receipt, scopes, spaces, users } from "./fixtures.ts"

const { tara, kiran, asha, dev, ravi, meera, lena, priya, sponsor, stranger, bob, alice } = users
const { coorg, hampi, flat } = ledgers

// A space and, if it keeps books, its ledger.
type Scope = { readonly space: SpaceId; readonly ledger?: LedgerId }

// The relations only a space has, such as can_manage_roles. The ledger has
// the rest, its people roles read from the space (D74).
const ledgerRelations: ReadonlySet<string> = new Set(AccountingRelations.ledger)
type OnSpaceOnly = Exclude<
  (typeof CoreRelations.space)[number] | (typeof AccountingRelations.space)[number],
  (typeof AccountingRelations.ledger)[number]
>
type Relation = (typeof AccountingRelations.ledger)[number] | OnSpaceOnly

// Assert many relations of one user on one space and its ledger at once.
const expectOn = Effect.fnUntraced(function* (
  user: UserId,
  scope: Scope & { readonly ledger: LedgerId },
  expected: Partial<Record<Relation, boolean>>,
) {
  const authz = yield* Authz
  for (const [relation, want] of Object.entries(expected)) {
    const object = ledgerRelations.has(relation) ? AccountingObj.ledger(scope.ledger) : Obj.space(scope.space)
    const got = yield* authz.check(user, relation as never, object)
    assert.strictEqual(got, want, `${user} ${relation} ${object.type}:${object.id}`)
  }
})

// The roles the command log records for a user in a space (D50), with the
// accounting module on.
const rolesIn = Effect.fnUntraced(function* (user: UserId, scope: Scope) {
  const authz = yield* Authz
  return yield* authz.roles(user, scope.space, heldRolesWith(accountingRoles))
})

// The ledger keeps the books of its space.
const link = Effect.fnUntraced(function* (scope: Scope & { readonly ledger: LedgerId }) {
  const authz = yield* Authz
  yield* authz.write(AccountingTuples.ledgerInSpace(scope.ledger, scope.space))
})

// The Coorg retreat of model.fga.yaml: an event in the sangha org.
const seedCoorg = Effect.gen(function* () {
  const authz = yield* Authz
  yield* authz.write([
    ...Tuples.orgRole(org, "owner", tara),
    ...Tuples.orgRole(org, "finance", kiran),
    ...Tuples.spaceInOrg(spaces.coorg, org),
    ...AccountingTuples.ledgerInSpace(coorg, spaces.coorg),
    ...AccountingTuples.ledgerRole(coorg, "treasurer", Grantee.user(asha)),
    ...Tuples.spaceRole(spaces.coorg, "organizer", Grantee.user(dev)),
    ...AccountingTuples.visibility(coorg, VisibilityPolicy.event),
  ])
  for (const u of [asha, dev]) yield* authz.grantRole(spaces.coorg, "participant", Grantee.user(u))
  yield* authz.addMember(spaces.coorg, members.coorgRavi)
  yield* authz.claimMember(members.coorgRavi, ravi)
  yield* authz.addMember(spaces.coorg, members.coorgMeera)
  yield* authz.claimMember(members.coorgMeera, meera)
  // The homestay is spending; Ravi's ticket and Meera's contribution are
  // between the ledger and one member.
  yield* recordEntry({ id: entries.coorgHomestay, ledgerId: coorg, spending: true, parties: [] })
  yield* recordEntry({
    id: entries.coorgRaviTicket,
    ledgerId: coorg,
    spending: false,
    parties: [members.coorgRavi],
  })
  yield* recordEntry({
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
        yield* link(scopes.hampi)
        yield* authz.grantRole(spaces.hampi, "owner", Grantee.user(meera))
        yield* authz.grantRole(spaces.hampi, "admin", Grantee.user(dev))
        yield* authz.grantRole(spaces.hampi, "participant", Grantee.user(asha))
        yield* setVisibility(hampi, VisibilityPolicy.event)

        yield* expectOn(meera, scopes.hampi, {
          can_manage_roles: true,
          can_change_visibility: true,
          can_close: true,
          can_record_money: true,
          can_approve_expense: true,
          can_view_member_detail: true,
        })
        yield* expectOn(dev, scopes.hampi, {
          can_record_money: true,
          can_approve_expense: true,
          can_manage_members: true,
          can_issue_receipt: true,
          can_view_member_detail: true,
          can_export_full: true,
          can_manage_roles: false,
          can_close: false,
        })
        yield* expectOn(asha, scopes.hampi, {
          can_view_summary: true,
          can_view_expenses: true,
          can_submit_expense: true,
          can_view_member_detail: false,
          can_approve_expense: false,
          can_record_money: false,
          can_manage_members: false,
          can_export_full: false,
        })
        yield* expectOn(stranger, scopes.hampi, { can_view_summary: false, can_submit_expense: false })

        // The command log records every ledger role held (D50); the app
        // shows its three (D46).
        assert.deepStrictEqual(yield* rolesIn(meera, scopes.hampi), ["owner", "organizer", "treasurer"])
        assert.deepStrictEqual(yield* rolesIn(dev, scopes.hampi), ["organizer", "treasurer"])
        assert.deepStrictEqual(yield* rolesIn(asha, scopes.hampi), ["participant"])
        assert.deepStrictEqual(yield* rolesIn(stranger, scopes.hampi), [])
        assert.deepStrictEqual(appRolesOf(yield* rolesIn(meera, scopes.hampi)), ["owner"])
        assert.deepStrictEqual(appRolesOf(yield* rolesIn(dev, scopes.hampi)), ["admin"])
        assert.deepStrictEqual(appRolesOf(yield* rolesIn(asha, scopes.hampi)), ["participant"])
        assert.deepStrictEqual(appRolesOf(yield* rolesIn(stranger, scopes.hampi)), [])
      }))

    it.effect("org roles reach the org's ledgers", () =>
      Effect.gen(function* () {
        yield* seedCoorg
        yield* expectOn(tara, scopes.coorg, { owner: true, can_manage_roles: true, can_close: true, can_view_member_detail: true })
        yield* expectOn(kiran, scopes.coorg, {
          auditor: true,
          can_view_member_detail: true,
          can_export_full: true,
          can_record_money: false,
          can_approve_expense: false,
        })
        // Org roles do not reach a ledger outside the org.
        yield* expectOn(tara, scopes.flat, { owner: false, can_view_summary: false })
        // The roles an org role gives are the actor's roles in the ledger (D50).
        assert.deepStrictEqual(yield* rolesIn(tara, scopes.coorg), ["owner", "organizer", "treasurer", "auditor"])
        assert.deepStrictEqual(yield* rolesIn(kiran, scopes.coorg), ["auditor"])
        assert.deepStrictEqual(yield* rolesIn(tara, scopes.flat), [])
      }))

    it.effect("an organizer approves expenses but does not see member detail until the owner allows it", () =>
      Effect.gen(function* () {
        yield* seedCoorg
        yield* expectOn(dev, scopes.coorg, {
          can_approve_expense: true,
          can_manage_members: true,
          can_view_member_detail: false,
          can_record_money: false,
          can_manage_roles: false,
        })
        yield* setVisibility(coorg, ["organizers_see_member_detail"])
        yield* expectOn(dev, scopes.coorg, { can_view_member_detail: true })
        yield* expectOn(ravi, scopes.coorg, { can_view_member_detail: false })
        yield* clearVisibility(coorg, ["organizers_see_member_detail"])
        yield* expectOn(dev, scopes.coorg, { can_view_member_detail: false })
      }))

    it.effect("the summary is public only when the owner makes it public, and shows nothing more", () =>
      Effect.gen(function* () {
        yield* seedCoorg
        yield* expectOn(stranger, scopes.coorg, { can_view_summary: false })
        yield* setVisibility(coorg, ["public_summary"])
        yield* expectOn(stranger, scopes.coorg, { can_view_summary: true, can_view_expenses: false })
      }))

    it.effect("in a group, members see each other's detail", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        yield* link(scopes.flat)
        yield* authz.grantRole(spaces.flat, "owner", Grantee.user(bob))
        yield* authz.grantRole(spaces.flat, "participant", Grantee.user(bob))
        yield* authz.grantRole(spaces.flat, "participant", Grantee.user(alice))
        yield* setVisibility(flat, VisibilityPolicy.group)
        yield* authz.write(AccountingTuples.entry({ id: entries.coorgLenaShare, ledgerId: flat, spending: false, parties: [] }))
        yield* authz.write(AccountingTuples.party(entries.coorgLenaShare, Grantee.user(bob)))

        yield* expectOn(alice, scopes.flat, { can_view_member_detail: true, can_export_full: true, can_record_money: false })
        assert.isTrue(yield* authz.check(alice, "can_view", AccountingObj.entry(entries.coorgLenaShare)))
        assert.isTrue(yield* authz.check(alice, "can_view_all_parties", AccountingObj.entry(entries.coorgLenaShare)))
        yield* expectOn(tara, scopes.flat, { can_view_summary: false })
      }))

    it.effect("roles depend on the ledger, and one person can hold several in one ledger (D50)", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        yield* seedCoorg
        yield* authz.grantRole(spaces.hampi, "owner", Grantee.user(meera))
        yield* link(scopes.hampi)
        yield* authz.write(AccountingTuples.ledgerRole(hampi, "treasurer", Grantee.user(meera)))
        yield* authz.grantRole(spaces.hampi, "participant", Grantee.user(asha))
        yield* setVisibility(hampi, VisibilityPolicy.event)

        yield* expectOn(asha, scopes.coorg, { treasurer: true, participant: true, can_record_money: true, can_view_member_detail: true })
        yield* expectOn(asha, scopes.hampi, {
          treasurer: false,
          participant: true,
          can_record_money: false,
          can_view_expenses: true,
          can_view_member_detail: false,
        })
        yield* expectOn(meera, scopes.hampi, { owner: true, can_record_money: true, can_manage_roles: true })
        yield* expectOn(meera, scopes.coorg, { participant: true, can_record_money: false, can_view_member_detail: false })

        // The roles the command log records, and the app roles they amount to.
        assert.deepStrictEqual(yield* rolesIn(meera, scopes.hampi), ["owner", "organizer", "treasurer"])
        assert.deepStrictEqual(yield* rolesIn(meera, scopes.coorg), ["participant"])
        assert.deepStrictEqual(yield* rolesIn(asha, scopes.hampi), ["participant"])
        assert.deepStrictEqual(yield* rolesIn(asha, scopes.coorg), ["treasurer", "participant"])
        assert.deepStrictEqual(appRolesOf(yield* rolesIn(meera, scopes.hampi)), ["owner"])
        assert.deepStrictEqual(appRolesOf(yield* rolesIn(meera, scopes.coorg)), ["participant"])
        assert.deepStrictEqual(appRolesOf(yield* rolesIn(asha, scopes.hampi)), ["participant"])

        const ledgersAshaSubmitsTo = yield* authz.listObjects(AccountingRelations, asha, "can_submit_expense", "ledger")
        assert.sameMembers(ledgersAshaSubmitsTo.map((o) => o.id), [coorg, hampi])
        const ledgersAshaRecordsIn = yield* authz.listObjects(AccountingRelations, asha, "can_record_money", "ledger")
        assert.deepStrictEqual(ledgersAshaRecordsIn, [AccountingObj.ledger(coorg)])
      }))

    it.effect("participants see spending entries and their own entries, not other people's", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        yield* seedCoorg
        const can = (user: UserId, relation: "can_view" | "can_view_all_parties" | "can_reverse", entry: typeof entries.coorgHomestay) =>
          authz.check(user, relation, AccountingObj.entry(entry))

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
        yield* authz.addMember(spaces.coorg, members.coorgLena)
        yield* authz.addMember(spaces.coorg, members.coorgPriya)
        yield* recordEntry({ id: entries.coorgLenaShare, ledgerId: coorg, spending: false, parties: [members.coorgLena] })
        yield* recordEntry({ id: entries.coorgPriyaShare, ledgerId: coorg, spending: false, parties: [members.coorgPriya] })

        yield* expectOn(lena, scopes.coorg, { participant: false, can_view_summary: false })
        assert.isFalse(yield* authz.check(lena, "can_view", AccountingObj.entry(entries.coorgLenaShare)))

        // Lena claims her invite: one tuple.
        yield* authz.claimMember(members.coorgLena, lena)

        yield* expectOn(lena, scopes.coorg, { participant: true, can_view_expenses: true, can_view_member_detail: false })
        assert.isTrue(yield* authz.check(lena, "can_view", AccountingObj.entry(entries.coorgLenaShare)))
        assert.isFalse(yield* authz.check(lena, "can_view_all_parties", AccountingObj.entry(entries.coorgLenaShare)))
        assert.isTrue(yield* authz.check(lena, "can_view", AccountingObj.entry(entries.coorgHomestay)))
        assert.isFalse(yield* authz.check(lena, "can_view", AccountingObj.entry(entries.coorgPriyaShare)))

        // Priya has not claimed hers.
        yield* expectOn(priya, scopes.coorg, { participant: false, can_view_summary: false })
        assert.isFalse(yield* authz.check(priya, "can_view", AccountingObj.entry(entries.coorgPriyaShare)))
        assert.isTrue(yield* authz.check(asha, "can_view", AccountingObj.entry(entries.coorgPriyaShare)))
        assert.isTrue(yield* authz.check(asha, "can_view_all_parties", AccountingObj.entry(entries.coorgPriyaShare)))
      }))

    it.effect("receipts and bank imports", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        yield* seedCoorg
        yield* authz.write(AccountingTuples.receipt({ id: receipt, ledgerId: coorg, recipient: members.coorgMeera }))
        yield* authz.write(AccountingTuples.bankImport({ id: bankImport, ledgerId: coorg, uploader: asha }))

        const r = AccountingObj.receipt(receipt)
        assert.isTrue(yield* authz.check(meera, "can_view", r))
        assert.isFalse(yield* authz.check(meera, "can_void", r))
        assert.isFalse(yield* authz.check(ravi, "can_view", r))
        assert.isTrue(yield* authz.check(asha, "can_void", r))

        const b = AccountingObj.bankImport(bankImport)
        assert.isTrue(yield* authz.check(asha, "can_review", b))
        assert.isFalse(yield* authz.check(dev, "can_view", b))
        assert.isTrue(yield* authz.check(kiran, "can_view", b))
        assert.isFalse(yield* authz.check(kiran, "can_review", b))
      }))

    it.effect("an auditor's access ends when it expires", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        yield* seedCoorg
        yield* authz.write(AccountingTuples.auditor(coorg, sponsor, DateTime.makeUnsafe("2027-03-01T00:00:00Z")))

        yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2027-02-10T00:00:00Z")))
        yield* expectOn(sponsor, scopes.coorg, { can_view_member_detail: true, can_view_expenses: true, can_record_money: false })
        assert.deepStrictEqual(yield* rolesIn(sponsor, scopes.coorg), ["auditor"])

        yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2027-03-02T00:00:00Z")))
        yield* expectOn(sponsor, scopes.coorg, { can_view_member_detail: false, can_view_expenses: false })
        assert.deepStrictEqual(yield* rolesIn(sponsor, scopes.coorg), [])
      }))

    it.effect("require fails with Forbidden when the answer is no", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        yield* seedCoorg
        yield* authz.require(asha, "can_record_money", AccountingObj.ledger(coorg))

        const error = yield* Effect.flip(authz.require(ravi, "can_record_money", AccountingObj.ledger(coorg)))
        assert.instanceOf(error, Forbidden)
        assert.strictEqual(error._tag, "Forbidden")
        assert.strictEqual(error.action, "can_record_money")
        assert.strictEqual(error.object, `ledger:${coorg}`)

        const onEntry = yield* Effect.flip(authz.require(dev, "can_view", AccountingObj.entry(entries.coorgMeeraContribution)))
        assert.strictEqual(onEntry.object, `entry:${entries.coorgMeeraContribution}`)

        // A caller recovers by tag.
        const recovered = yield* authz.require(stranger, "can_view_summary", AccountingObj.ledger(coorg)).pipe(
          Effect.as("allowed"),
          Effect.catchTag("Forbidden", () => Effect.succeed("forbidden")),
        )
        assert.strictEqual(recovered, "forbidden")
      }))

    it.effect("a revoked role loses its access", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        yield* seedCoorg
        yield* authz.grantRole(spaces.coorg, "admin", Grantee.user(meera))
        yield* expectOn(meera, scopes.coorg, { can_record_money: true, can_approve_expense: true, can_view_member_detail: true })
        assert.deepStrictEqual(yield* rolesIn(meera, scopes.coorg), ["organizer", "treasurer", "participant"])
        assert.deepStrictEqual(appRolesOf(yield* rolesIn(meera, scopes.coorg)), ["admin", "participant"])

        yield* authz.revokeRole(spaces.coorg, "admin", Grantee.user(meera))
        yield* expectOn(meera, scopes.coorg, {
          can_record_money: false,
          can_approve_expense: false,
          can_view_member_detail: false,
          can_view_expenses: true,
        })
        assert.deepStrictEqual(yield* rolesIn(meera, scopes.coorg), ["participant"])
        assert.deepStrictEqual(appRolesOf(yield* rolesIn(meera, scopes.coorg)), ["participant"])

        // A participant who is removed sees nothing, and loses the entries
        // that are not their own.
        yield* authz.revokeRole(spaces.coorg, "participant", Grantee.member(members.coorgMeera))
        yield* expectOn(meera, scopes.coorg, { participant: false, can_view_summary: false, can_submit_expense: false })
        assert.isFalse(yield* authz.check(meera, "can_view", AccountingObj.entry(entries.coorgHomestay)))
        // A party to an entry still sees that entry (docs/authz.md: their own detail).
        assert.isTrue(yield* authz.check(meera, "can_view", AccountingObj.entry(entries.coorgMeeraContribution)))

        const error = yield* Effect.flip(authz.require(meera, "can_submit_expense", AccountingObj.ledger(coorg)))
        assert.strictEqual(error._tag, "Forbidden")
      }))

    it.effect("a space without a ledger holds its people's roles, and they reach no other ledger (D74)", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        yield* seedCoorg
        const picnic = { space: spaces.picnic }
        yield* authz.grantRole(picnic.space, "owner", Grantee.user(bob))
        yield* authz.grantRole(picnic.space, "participant", Grantee.user(alice))
        assert.deepStrictEqual(yield* rolesIn(bob, picnic), ["owner", "organizer"])
        assert.deepStrictEqual(yield* rolesIn(alice, picnic), ["participant"])
        assert.isTrue(yield* authz.check(bob, "can_close", Obj.space(spaces.picnic)))
        assert.isFalse(yield* authz.check(alice, "can_manage_members", Obj.space(spaces.picnic)))
        // The picnic's people hold nothing in Coorg, and Coorg's nothing in the picnic.
        assert.deepStrictEqual(yield* rolesIn(bob, scopes.coorg), [])
        assert.deepStrictEqual(yield* rolesIn(dev, picnic), [])
        assert.isFalse(yield* authz.check(bob, "owner", AccountingObj.ledger(coorg)))
      }))

    it.effect("who sees a space's members and history: its organizers, the org's finance people, and in a group its participants", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        yield* seedCoorg
        // An event: the organizers and the org's finance people.
        yield* expectOn(tara, scopes.coorg, { can_view_members: true, can_view_history: true, can_manage_modules: true })
        yield* expectOn(dev, scopes.coorg, { can_view_members: true, can_view_history: true, can_manage_modules: false })
        yield* expectOn(kiran, scopes.coorg, { can_view_members: true, can_view_history: true, can_manage_members: false })
        yield* expectOn(ravi, scopes.coorg, { can_view_members: false, can_view_history: false })
        // A treasurer named on the ledger alone keeps the books but does not
        // organize the space.
        yield* expectOn(asha, scopes.coorg, { can_record_money: true, can_view_members: false, admin: false })
        // A group: its participants see each other.
        yield* link(scopes.flat)
        yield* authz.write(Tuples.memberVisibility(spaces.flat, "group"))
        yield* authz.grantRole(spaces.flat, "participant", Grantee.user(alice))
        yield* expectOn(alice, scopes.flat, { can_view_members: true, can_view_history: true, can_manage_members: false })
        yield* expectOn(bob, scopes.flat, { can_view_members: false })
      }))

    it.effect("an admin given before the ledger opens keeps its books once it does (D46)", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        yield* authz.grantRole(spaces.hampi, "admin", Grantee.user(dev))
        assert.isTrue(yield* authz.check(dev, "admin", Obj.space(spaces.hampi)))
        assert.deepStrictEqual(yield* rolesIn(dev, scopes.hampi), ["organizer"])
        yield* link(scopes.hampi)
        yield* expectOn(dev, scopes.hampi, { treasurer: true, can_record_money: true, can_manage_roles: false })
        assert.deepStrictEqual(yield* rolesIn(dev, scopes.hampi), ["organizer", "treasurer"])
        assert.deepStrictEqual(appRolesOf(yield* rolesIn(dev, scopes.hampi)), ["admin"])
      }))

    it.effect("contextual tuples count for one check only", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        yield* seedCoorg
        const extra = AccountingTuples.ledgerRole(coorg, "treasurer", Grantee.user(ravi))
        assert.isTrue(yield* authz.check(ravi, "can_record_money", AccountingObj.ledger(coorg), { contextualTuples: extra }))
        assert.isFalse(yield* authz.check(ravi, "can_record_money", AccountingObj.ledger(coorg)))
      }))
  })
})
