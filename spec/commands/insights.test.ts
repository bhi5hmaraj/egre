// ledger.insights through dispatch: the numbers behind the event page's
// charts (docs/spec.md, Views). A reversed entry leaves no trace in them, and
// they are refused to anyone who may not see member detail, as balances.get
// is (TD14).
import { Category, type EntryForm, entryReverse, ledgerInsights, Weight } from "@egre/accounting"
import { defaultModules, modules } from "@egre/api"
import { Dispatcher, inviteClaim, inviteCreate } from "@egre/commands"
import { commandsTestLayer, commandsTestServers } from "@egre/commands/testing"
import { CalendarDate, type Member } from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { addMember, agentFor, asha, createRetreat, header, paise, payment, ravi, record, ref, stranger } from "./fixtures.ts"

const share = (member: Member) => ({ member: ref(member), weight: Weight.make(1) })

// `payer` paid `amount` for `category` on `date`, split equally among `among`.
const sharedSpend = (
  date: string,
  payer: Member,
  amount: number,
  category: string,
  among: ReadonlyArray<Member>,
): EntryForm => ({
  _tag: "spend+split",
  ...header,
  date: CalendarDate.make(date),
  payee: category,
  amount: paise(amount),
  category: Category.make(category),
  subcategory: null,
  paidBy: { _tag: "Fronted", member: ref(payer) },
  among: [share(among[0]!), ...among.slice(1).map(share)],
})

layer(commandsTestServers)("ledger.insights", (it) => {
  it.layer(commandsTestLayer(modules, { defaultModules }), { buildPerTest: true })((it) => {
    it.effect("sums the books by source, category, day and member; a reversal leaves no trace", () =>
      Effect.gen(function* () {
        const dispatcher = yield* Dispatcher
        const { space, ledger, member: ashaM } = yield* createRetreat()
        const raviM = yield* addMember(space.id, "ravi")
        const meeraM = yield* addMember(space.id, "meera")
        const devM = yield* addMember(space.id, "dev")
        const everyone = [ashaM, raviM, meeraM]

        // Ravi pays ₹5,000 into the bank; Asha pays ₹3,000 for food on
        // 1 March and Ravi ₹1,500 for a boat on 3 March, each split among
        // the three of them.
        yield* record(ledger.id, { ...payment(raviM, 5000), date: CalendarDate.make("2026-02-20") })
        yield* record(ledger.id, sharedSpend("2026-03-01", ashaM, 3000, "Food", everyone))
        yield* record(ledger.id, sharedSpend("2026-03-03", raviM, 1500, "Activities", everyone))
        const before = yield* dispatcher.run(ledgerInsights, { ledgerId: ledger.id }, asha)

        // By hand. Shares: ₹1,000 + ₹500 each. Asha paid ₹3,000, so she is
        // owed ₹1,500; Ravi paid ₹1,500 and ₹5,000 in, so he is owed ₹5,000;
        // Meera paid nothing and owes ₹1,500. Dev took no part.
        assert.deepStrictEqual(
          before.spending.map((c) => [c.category, c.amount]),
          [["Food", paise(3000)], ["Activities", paise(1500)]],
        )
        assert.deepStrictEqual(before.moneyIn.map((s) => [s.source, s.amount]), [["CostRecovery", paise(4500)]])
        assert.deepStrictEqual(before.totals, { moneyIn: paise(4500), spent: paise(4500), left: paise(5000) })
        assert.deepStrictEqual(before.held, { bank: paise(5000), cash: 0 })
        // The event holds Ravi's ₹5,000, so its members are owed that much net.
        assert.strictEqual(before.owedByMembers, paise(-5000))
        assert.strictEqual(before.overTime.unit, "day")
        assert.deepStrictEqual(before.overTime.points.map((p) => [p.from, p.amount]), [
          ["2026-03-01", paise(3000)],
          ["2026-03-02", 0],
          ["2026-03-03", paise(1500)],
        ])
        const positions = Object.fromEntries(
          before.members.map((m) => [m.memberId, { paid: m.paid, share: m.share, net: m.net }]),
        )
        assert.deepStrictEqual(positions, {
          [ashaM.id]: { paid: paise(3000), share: paise(1500), net: paise(-1500) },
          [raviM.id]: { paid: paise(6500), share: paise(1500), net: paise(-5000) },
          [meeraM.id]: { paid: 0, share: paise(1500), net: paise(1500) },
        })
        assert.strictEqual(before.entries, 3)

        // Then Dev is put down for a ₹90,000 trip in June, in a category of
        // its own, and Asha reverses it. Had it stayed, it would add a
        // category, a member, and stretch the days past 60 into weeks.
        const mistake = yield* record(ledger.id, sharedSpend("2026-06-30", devM, 90_000, "Travel", [devM, meeraM]))
        const during = yield* dispatcher.run(ledgerInsights, { ledgerId: ledger.id }, asha)
        assert.strictEqual(during.overTime.unit, "week")
        assert.include(during.spending.map((c) => c.category), "Travel")
        yield* dispatcher.run(entryReverse, { ledgerId: ledger.id, entryId: mistake.id, reason: "Not ours" }, asha)

        // Nothing of it is left but the two entries in the count.
        const after = yield* dispatcher.run(ledgerInsights, { ledgerId: ledger.id }, asha)
        assert.deepStrictEqual({ ...after, entries: before.entries }, { ...before })
        assert.strictEqual(after.entries, before.entries + 2)
      }))

    it.effect("a new event has no numbers yet", () =>
      Effect.gen(function* () {
        const dispatcher = yield* Dispatcher
        const { ledger } = yield* createRetreat()
        const insights = yield* dispatcher.run(ledgerInsights, { ledgerId: ledger.id }, asha)
        assert.deepStrictEqual(
          { ...insights },
          {
            entries: 0,
            moneyIn: [],
            spending: [],
            held: { bank: 0, cash: 0 },
            owedByMembers: 0,
            other: 0,
            totals: { moneyIn: 0, spent: 0, left: 0 },
            overTime: { unit: "day", points: [] },
            members: [],
          },
        )
      }))

    it.effect("a stranger is refused, and so is a participant of an event (TD14); an agent for the owner reads", () =>
      Effect.gen(function* () {
        const dispatcher = yield* Dispatcher
        const { space, ledger } = yield* createRetreat()
        const raviM = yield* addMember(space.id, "ravi")
        yield* record(ledger.id, payment(raviM, 5000))

        const refused = yield* dispatcher.run(ledgerInsights, { ledgerId: ledger.id }, stranger).pipe(Effect.flip)
        assert.strictEqual(refused._tag, "Forbidden")

        // Ravi claims his member: an event's participant sees no member
        // detail by default (D6), so not these numbers either.
        const link = yield* dispatcher.run(
          inviteCreate,
          { spaceId: space.id, kind: "member", memberId: raviM.id, email: null },
          asha,
        )
        yield* dispatcher.run(inviteClaim, { token: link.token }, ravi)
        const participant = yield* dispatcher.run(ledgerInsights, { ledgerId: ledger.id }, ravi).pipe(Effect.flip)
        assert.strictEqual(participant._tag, "Forbidden")

        // A read is open to an agent acting for someone who may read (D39).
        const byAgent = yield* dispatcher.run(ledgerInsights, { ledgerId: ledger.id }, agentFor("asha"))
        assert.strictEqual(byAgent.totals.left, paise(5000))
      }))
  })
})
