// The first commands, each through dispatch, and the story they exist for:
// the organizer of a past retreat reconciles its books (D49).
import {
  AccountingObj,
  AccountPath,
  balancesGet,
  type EntryForm,
  entryList,
  entryReverse,
  EntrySeq,
  ledgerExport,
  ledgerOpen,
} from "@egre/accounting"
import { defaultModules, modules } from "@egre/api"
import { Authz } from "@egre/authz"
import {
  commandHistory,
  Dispatcher,
  inviteClaim,
  inviteCreate,
  inviteRevoke,
  memberList,
  roleGrant,
  roleRevoke,
} from "@egre/commands"
import { commandsTestLayer, commandsTestServers } from "@egre/commands/testing"
import { Email, type Member } from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import {
  addMember,
  asha,
  commandLogRows,
  createRetreat,
  frontedSpend,
  header,
  meera,
  paise,
  payment,
  ravi,
  record,
  ref,
} from "./fixtures.ts"

// The ticket for the retreat: ₹5,000 for each of them.
const ticket = (member: Member) => ({ member: ref(member), amount: paise(5000) })
const tickets = (first: Member, ...rest: ReadonlyArray<Member>): EntryForm => ({
  _tag: "charge",
  ...header,
  payee: "Tickets",
  lines: [ticket(first), ...rest.map(ticket)],
})

layer(commandsTestServers)("commands", (it) => {
  it.layer(commandsTestLayer(modules, { defaultModules }), { buildPerTest: true })((it) => {
    it.effect("space.create makes the space, the owner and the owner's member, and by default its books", () =>
      Effect.gen(function* () {
        const { space, ledger, member } = yield* createRetreat()
        assert.strictEqual(space.slug, "coorg")
        assert.strictEqual(space.kind, "event")
        assert.strictEqual(member.handle, "asha")
        assert.strictEqual(member.userId, asha.userId)
        assert.strictEqual(member.spaceId, space.id)
        assert.strictEqual(ledger.spaceId, space.id)
        // Two events with the same slug are fine: each has its own org.
        const other = yield* createRetreat(asha, "coorg")
        assert.notStrictEqual(other.space.orgId, space.orgId)
        // A space keeps one set of books.
        const dispatcher = yield* Dispatcher
        const again = yield* dispatcher.run(ledgerOpen, { spaceId: space.id }, asha).pipe(Effect.flip)
        assert.strictEqual(again._tag, "Conflict")
      }))

    it.effect("member.add and member.list", () =>
      Effect.gen(function* () {
        const { space } = yield* createRetreat()
        const ravi = yield* addMember(space.id, "ravi")
        assert.isNull(ravi.userId)
        const dispatcher = yield* Dispatcher
        const members = yield* dispatcher.run(memberList, { spaceId: space.id }, asha)
        assert.deepStrictEqual(members.map((m) => m.handle), ["asha", "ravi"])
        const taken = yield* addMember(space.id, "ravi").pipe(Effect.flip)
        assert.strictEqual(taken._tag, "Conflict")
      }))

    it.effect("role.grant and role.revoke change what the user may do", () =>
      Effect.gen(function* () {
        const { space, ledger } = yield* createRetreat()
        const dispatcher = yield* Dispatcher
        const authz = yield* Authz
        const input = { spaceId: space.id, userId: meera.userId, role: "admin" as const }
        yield* dispatcher.run(roleGrant, input, asha)
        assert.isTrue(yield* authz.check(meera.userId, "can_record_money", AccountingObj.ledger(ledger.id)))
        yield* dispatcher.run(roleRevoke, input, asha)
        assert.isFalse(yield* authz.check(meera.userId, "can_record_money", AccountingObj.ledger(ledger.id)))
      }))

    it.effect("entry.record posts the form's postings and flags self-approval (D51)", () =>
      Effect.gen(function* () {
        const { space, ledger, member: ashaMember } = yield* createRetreat()
        const raviMember = yield* addMember(space.id, "ravi")
        const own = yield* record(ledger.id, frontedSpend(ashaMember, 12_000))
        assert.strictEqual(own.seq, 1)
        assert.deepStrictEqual(
          own.postings.map((p) => [p.account, p.amount]),
          [["Expenses:Accommodation", paise(12_000)], ["Assets:Members:asha", paise(-12_000)]],
        )
        assert.isTrue(own.selfApproved)
        const others = yield* record(ledger.id, payment(raviMember, 5000))
        assert.isFalse(others.selfApproved)
        const rows = yield* commandLogRows("entry.record")
        assert.deepStrictEqual(rows.map((r) => r.selfApproved), [true, false])
      }))

    it.effect("entry.record refuses a member of another ledger", () =>
      Effect.gen(function* () {
        const { ledger } = yield* createRetreat()
        const elsewhere = yield* createRetreat(asha, "hampi")
        const error = yield* record(ledger.id, frontedSpend(elsewhere.member, 100)).pipe(Effect.flip)
        assert.strictEqual(error._tag, "InvalidEntry")
      }))

    it.effect("entry.reverse posts the negation with a reason, once", () =>
      Effect.gen(function* () {
        const { ledger, member } = yield* createRetreat()
        const entry = yield* record(ledger.id, frontedSpend(member, 300))
        const dispatcher = yield* Dispatcher
        const input = { ledgerId: ledger.id, entryId: entry.id, reason: "Typed the wrong amount" }
        const reversal = yield* dispatcher.run(entryReverse, input, asha)
        assert.strictEqual(reversal.kind, "reversal")
        assert.strictEqual(reversal.reversesId, entry.id)
        assert.strictEqual(reversal.reason, "Typed the wrong amount")
        assert.strictEqual(reversal.date, entry.date)
        assert.deepStrictEqual(reversal.postings.map((p) => p.amount), entry.postings.map((p) => -p.amount))
        assert.isTrue(reversal.selfApproved)
        const again = yield* dispatcher.run(entryReverse, input, asha).pipe(Effect.flip)
        assert.strictEqual(again._tag, "Conflict")
      }))

    it.effect("entry.list pages through the entries in number order", () =>
      Effect.gen(function* () {
        const { ledger, member } = yield* createRetreat()
        for (const amount of [100, 200, 300]) yield* record(ledger.id, frontedSpend(member, amount))
        const dispatcher = yield* Dispatcher
        const page = yield* dispatcher.run(entryList, { ledgerId: ledger.id, afterSeq: EntrySeq.make(1), limit: 1 }, asha)
        assert.deepStrictEqual(page.map((e) => e.seq), [2])
      }))

    it.effect("invite.create, invite.claim and invite.revoke", () =>
      Effect.gen(function* () {
        const { space, ledger } = yield* createRetreat()
        const raviMember = yield* addMember(space.id, "ravi")
        const dispatcher = yield* Dispatcher
        const authz = yield* Authz
        const link = yield* dispatcher.run(
          inviteCreate,
          { spaceId: space.id, kind: "member", memberId: raviMember.id, email: null },
          asha,
        )
        const claimed = yield* dispatcher.run(inviteClaim, { token: link.token }, ravi)
        assert.deepStrictEqual(claimed, { spaceId: space.id, memberId: raviMember.id })
        // Ravi is a participant through his member (D47).
        assert.isTrue(yield* authz.check(ravi.userId, "participant", AccountingObj.ledger(ledger.id)))
        const reused = yield* dispatcher.run(inviteClaim, { token: link.token }, meera).pipe(Effect.flip)
        assert.deepStrictEqual([reused._tag, (reused as { reason?: string }).reason], ["InviteUnusable", "claimed"])

        const admin = yield* dispatcher.run(
          inviteCreate,
          { spaceId: space.id, kind: "admin", memberId: null, email: Email.make("meera@example.com") },
          asha,
        )
        yield* dispatcher.run(inviteRevoke, { spaceId: space.id, inviteId: admin.inviteId }, asha)
        const revoked = yield* dispatcher.run(inviteClaim, { token: admin.token }, meera).pipe(Effect.flip)
        assert.deepStrictEqual([revoked._tag, (revoked as { reason?: string }).reason], ["InviteUnusable", "revoked"])

        const noMember = yield* dispatcher
          .run(inviteCreate, { spaceId: space.id, kind: "member", memberId: null, email: null }, asha)
          .pipe(Effect.flip)
        assert.strictEqual(noMember._tag, "InvalidInput")
      }))

    it.effect("an admin invite makes the claimer an admin", () =>
      Effect.gen(function* () {
        const { space, ledger } = yield* createRetreat()
        const dispatcher = yield* Dispatcher
        const invite = yield* dispatcher.run(
          inviteCreate,
          { spaceId: space.id, kind: "admin", memberId: null, email: Email.make("meera@example.com") },
          asha,
        )
        yield* dispatcher.run(inviteClaim, { token: invite.token }, meera)
        const authz = yield* Authz
        assert.isTrue(yield* authz.check(meera.userId, "can_record_money", AccountingObj.ledger(ledger.id)))
      }))

    it.effect("invite.revoke refuses an invite of another event", () =>
      Effect.gen(function* () {
        const coorg = yield* createRetreat()
        const hampi = yield* createRetreat(asha, "hampi")
        const dispatcher = yield* Dispatcher
        const invite = yield* dispatcher.run(
          inviteCreate,
          { spaceId: hampi.space.id, kind: "member", memberId: hampi.member.id, email: null },
          asha,
        )
        const error = yield* dispatcher
          .run(inviteRevoke, { spaceId: coorg.space.id, inviteId: invite.inviteId }, asha)
          .pipe(Effect.flip)
        assert.strictEqual(error._tag, "NotFound")
      }))

    it.effect("the organizer reconciles a past retreat", () =>
      Effect.gen(function* () {
        const dispatcher = yield* Dispatcher
        // Asha kept the books and attended. Ravi and Meera attended.
        const { space, ledger, member: ashaM } = yield* createRetreat()
        const raviM = yield* addMember(space.id, "ravi")
        const meeraM = yield* addMember(space.id, "meera")

        // A ₹5,000 ticket each. Ravi paid in full; Meera paid ₹4,000, which
        // was first typed as ₹3,000. Asha paid the ₹12,000 homestay herself.
        yield* record(ledger.id, tickets(ashaM, raviM, meeraM))
        yield* record(ledger.id, payment(raviM, 5000))
        const typo = yield* record(ledger.id, payment(meeraM, 3000))
        yield* dispatcher.run(entryReverse, { ledgerId: ledger.id, entryId: typo.id, reason: "Meera paid ₹4,000" }, asha)
        yield* record(ledger.id, payment(meeraM, 4000))
        const homestay = yield* record(ledger.id, frontedSpend(ashaM, 12_000))
        assert.isTrue(homestay.selfApproved)

        const balances = yield* dispatcher.run(balancesGet, { ledgerId: ledger.id }, asha)
        const account = (path: string) =>
          balances.accounts.find((b) => b.account === AccountPath.make(path))?.amount ?? 0
        assert.strictEqual(account("Income:Tickets"), paise(-15_000))
        assert.strictEqual(account("Assets:Bank:hdfc"), paise(9000))
        assert.strictEqual(account("Expenses:Accommodation"), paise(12_000))
        // Ravi is square; Meera owes ₹1,000; the event owes Asha ₹7,000.
        assert.strictEqual(account("Assets:Members:ravi"), 0)
        assert.strictEqual(account("Assets:Members:meera"), paise(1000))
        assert.strictEqual(account("Assets:Members:asha"), paise(-7000))
        assert.strictEqual(balances.accounts.reduce((s, b) => s + b.amount, 0), 0)
        assert.deepStrictEqual(
          balances.settlements.map((s) => [s.from, s.to, s.amount]),
          [[meeraM.id, ashaM.id, paise(1000)]],
        )

        const { journal } = yield* dispatcher.run(ledgerExport, { ledgerId: ledger.id }, asha)
        assert.include(journal, "; Coorg retreat")
        assert.strictEqual(journal.match(/; egre-entry: /g)?.length, 6)
        assert.include(journal, "; egre-links: 4")

        // Ravi claims his member and sees he took part; the books stay closed to him.
        const link = yield* dispatcher.run(
          inviteCreate,
          { spaceId: space.id, kind: "member", memberId: raviM.id, email: null },
          asha,
        )
        yield* dispatcher.run(inviteClaim, { token: link.token }, ravi)
        const authz = yield* Authz
        assert.isTrue(yield* authz.check(ravi.userId, "can_view_expenses", AccountingObj.ledger(ledger.id)))
        const refused = yield* dispatcher.run(balancesGet, { ledgerId: ledger.id }, ravi).pipe(Effect.flip)
        assert.strictEqual(refused._tag, "Forbidden")

        // The history says who did what, newest first.
        const history = yield* dispatcher.run(commandHistory, { spaceId: space.id }, asha)
        assert.deepStrictEqual(
          history.map((h) => h.name).reverse(),
          [
            // space.create and invite.claim name the space in their result
            // (D40). The money commands are in the history of the ledger's
            // space.
            "space.create",
            "ledger.open",
            "member.add",
            "member.add",
            "entry.record",
            "entry.record",
            "entry.record",
            "entry.reverse",
            "entry.record",
            "entry.record",
            "invite.create",
            "invite.claim",
          ],
        )
        assert.isTrue(history.every((h) => h.status === "succeeded" && h.actor._tag === "user"))
      }))
  })
})
