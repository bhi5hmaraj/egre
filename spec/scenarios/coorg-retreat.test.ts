// Scenario: reconcile the Coorg retreat (docs/testing.md, "3. Scenarios";
// D49, the first release's goal).
//
// Twenty people went to Coorg in February 2026. Asha organized it and kept
// the books; Kiran helped as an admin. Both attended. Tickets were ₹12,000,
// or ₹8,000 for the two students. Most paid in full into the HDFC account;
// four paid part, Ravi paid ₹3,000 too much, and Kiran paid nothing in but
// bought the groceries himself. Asha paid the bus herself. A coffee company
// sponsored ₹20,000. Kiran typed one bill as ₹45,000 instead of ₹4,500; Asha
// reversed it with a reason and entered it again.
//
// Then the balances are the ones worked out by hand below, the suggested
// settlements clear every member, the export is the golden journal and
// hledger agrees with it, and the history shows who did what and why.
//
// The golden file spec/golden/coorg.journal changes only when a person
// accepts it (D66): run once with EGRE_ACCEPT_GOLDEN=1, read the diff, commit.
import { Category, type EntryForm, type PaidBy } from "@egre/accounting"
import { assert, layer } from "@effect/vitest"
import { CalendarDate, Handle, type Member, Slug } from "@egre/domain"
import { Effect } from "effect"
import { type Person, ref, rupees, Scenario } from "./harness.ts"

// ---------------------------------------------------------------------------
// The story's numbers
// ---------------------------------------------------------------------------

const ticket = 12_000
const studentTicket = 8_000

// Everyone who went, and their ticket.
const attendees: ReadonlyArray<readonly [handle: string, ticket: number]> = [
  ["asha", ticket],
  ["kiran", ticket],
  ["ravi", ticket],
  ["meera", ticket],
  ["priya", ticket],
  ["arjun", ticket],
  ["divya", ticket],
  ["rahul", ticket],
  ["sneha", ticket],
  ["vikram", ticket],
  ["ananya", ticket],
  ["karthik", ticket],
  ["lakshmi", ticket],
  ["rohan", ticket],
  ["pooja", ticket],
  ["siddharth", ticket],
  ["nisha", ticket],
  ["aditya", ticket],
  ["kavya", studentTicket],
  ["manoj", studentTicket],
]

// Payments into the HDFC account, by date. Kiran paid nothing in.
const payments: ReadonlyArray<readonly [handle: string, date: string, rupees: number]> = [
  ["asha", "2026-01-06", 12_000],
  ["meera", "2026-01-07", 12_000],
  ["priya", "2026-01-08", 12_000],
  ["arjun", "2026-01-08", 12_000],
  ["divya", "2026-01-09", 12_000],
  ["rahul", "2026-01-10", 12_000],
  ["sneha", "2026-01-11", 12_000],
  ["vikram", "2026-01-12", 12_000],
  ["ananya", "2026-01-12", 12_000],
  ["karthik", "2026-01-14", 12_000],
  ["lakshmi", "2026-01-15", 12_000],
  ["rohan", "2026-01-16", 12_000],
  ["pooja", "2026-01-18", 12_000],
  ["kavya", "2026-01-18", 8_000],
  ["ravi", "2026-01-19", 15_000], // ₹3,000 more than his ticket
  ["manoj", "2026-01-22", 5_000], // part of ₹8,000
  ["siddharth", "2026-01-25", 6_000], // part of ₹12,000
  ["nisha", "2026-01-28", 9_000], // part
  ["aditya", "2026-02-02", 11_000], // part
]

// Each member's balance at the end, worked out by hand from the story.
// Positive: they owe the event. Negative: the event owes them.
//   asha       12,000 ticket − 12,000 paid − 22,000 bus she paid       = −22,000
//   kiran      12,000 ticket −  6,500 groceries + 6,500 paid back       = +12,000
//   ravi       12,000 − 15,000                                         =  −3,000
//   manoj       8,000 −  5,000                                         =  +3,000
//   siddharth  12,000 −  6,000                                         =  +6,000
//   nisha      12,000 −  9,000                                         =  +3,000
//   aditya     12,000 − 11,000                                         =  +1,000
//   everyone else paid exactly their ticket                           =       0
// The debts (25,000) equal the credits (25,000): members can settle among
// themselves with nothing left over.
const expectedMemberBalances: Record<string, number> = {
  asha: -22_000,
  kiran: 12_000,
  ravi: -3_000,
  manoj: 3_000,
  siddharth: 6_000,
  nisha: 3_000,
  aditya: 1_000,
}

// Every account at the end, by hand.
//   Bank: 210,000 paid in + 20,000 sponsorship − 150,000 homestay
//         − 48,000 caterer − 4,500 coffee tour − 6,500 to Kiran      = 21,000
//   Tickets: 18 × 12,000 + 2 × 8,000                                 = 232,000
//   Food: 6,500 groceries + 48,000 caterer                            = 54,500
//   The ₹45,000 typo and its reversal cancel out.
const expectedAccounts: Record<string, number> = {
  "Assets:Bank:hdfc": 21_000,
  "Assets:Members:asha": -22_000,
  "Assets:Members:kiran": 12_000,
  "Assets:Members:ravi": -3_000,
  "Assets:Members:manoj": 3_000,
  "Assets:Members:siddharth": 6_000,
  "Assets:Members:nisha": 3_000,
  "Assets:Members:aditya": 1_000,
  "Income:Tickets": -232_000,
  "Income:Sponsorship": -20_000,
  "Expenses:Accommodation": 150_000,
  "Expenses:Food": 54_500,
  "Expenses:Transport": 22_000,
  "Expenses:Activities": 4_500,
}

const reason = "Typed ₹45,000 for ₹4,500: the estate's bill says ₹4,500"

// ---------------------------------------------------------------------------
// Forms
// ---------------------------------------------------------------------------

const hdfc = { _tag: "Bank", name: Slug.make("hdfc") } as const
const header = (date: string, payee: string, memo = "") =>
  ({ date: CalendarDate.make(date), payee, memo, source: "manual", sourceRef: null }) as const
const spend = (date: string, payee: string, memo: string, amount: number, category: string, paidBy: PaidBy): EntryForm => ({
  _tag: "spend",
  ...header(date, payee, memo),
  amount: rupees(amount),
  category: Category.make(category),
  subcategory: null,
  paidBy,
})
const fronted = (member: Member): PaidBy => ({ _tag: "Fronted", member: ref(member) })

const nonEmpty = <A>(items: ReadonlyArray<A>): readonly [A, ...Array<A>] => [items[0]!, ...items.slice(1)]

// Rupees as paise, keyed by handle or account: how the checks compare.
const inPaise = (amounts: Record<string, number>): Record<string, number> =>
  Object.fromEntries(Object.entries(amounts).map(([key, amount]) => [key, rupees(amount)]))

layer(Scenario.layer, { excludeTestServices: true })("Scenario: reconcile the Coorg retreat", (it) => {
  it.effect("20 people, tickets, expenses, a sponsor, an admin who attended and a correction balance to the rupee", () =>
    Effect.gen(function* () {
      // -------------------------------------------------------------------
      // Given the retreat's books, owned by Asha, with Kiran as an admin
      // -------------------------------------------------------------------
      const asha = yield* Scenario.signUp("Asha")
      const kiran = yield* Scenario.signUp("Kiran")
      const created = yield* asha.api.spaces.create({
        headers: {},
        payload: {
          kind: "event",
          slug: Slug.make("coorg-2026"),
          name: "Coorg retreat 2026",
          handle: Handle.make("asha"),
          displayName: "Asha",
        },
      })
      // Accounting is on by default: the retreat's books open in the same
      // call (D76).
      const ledger = Scenario.booksOf(created)
      // People are the space's; money is the ledger's.
      const space = { spaceId: created.space.id }
      const params = { ledgerId: ledger.id }

      // Asha puts the other 19 people on the books.
      const members = new Map<string, Member>([["asha", created.member]])
      for (const [handle] of attendees.slice(1)) {
        const displayName = handle[0]!.toUpperCase() + handle.slice(1)
        const added = yield* asha.api.members.add({
          params: space,
          headers: {},
          payload: { handle: Handle.make(handle), displayName, email: null },
        })
        members.set(handle, added)
      }
      const member = (handle: string) => members.get(handle)!

      // Kiran becomes an admin, and claims the member he is as an attendee.
      yield* asha.api.roles.grant({ params: space, headers: {}, payload: { userId: kiran.userId, role: "admin" } })
      const kiransLink = yield* asha.api.invites.create({
        params: space,
        headers: {},
        payload: { kind: "member", memberId: member("kiran").id, email: null },
      })
      yield* kiran.api.invites.claim({ headers: {}, payload: { token: kiransLink.token } })

      const record = (by: Person, form: EntryForm) => by.api.entries.record({ params, headers: {}, payload: { form } })
      const payment = ([handle, date, amount]: (typeof payments)[number]): EntryForm => ({
        _tag: "payment",
        ...header(date, member(handle).displayName),
        member: ref(member(handle)),
        amount: rupees(amount),
        receivedBy: hdfc,
      })

      // -------------------------------------------------------------------
      // When the money is recorded, in the order it happened
      // -------------------------------------------------------------------
      // Asha charges everyone their ticket.
      yield* record(asha, {
        _tag: "charge",
        ...header("2026-01-05", "Coorg retreat tickets"),
        lines: nonEmpty(attendees.map(([handle, amount]) => ({ member: ref(member(handle)), amount: rupees(amount) }))),
      })
      // Payments come in, and on 20 January the sponsor gives ₹20,000.
      for (const paid of payments.filter(([, date]) => date < "2026-01-20")) yield* record(asha, payment(paid))
      yield* record(asha, {
        _tag: "donation",
        ...header("2026-01-20", "Sahyadri Coffee Co.", "Sponsorship"),
        amount: rupees(20_000),
        receivedBy: hdfc,
        income: "Sponsorship",
      })
      for (const paid of payments.filter(([, date]) => date > "2026-01-20")) yield* record(asha, payment(paid))

      // The retreat: the homestay from the bank, the bus Asha paid herself,
      // the groceries Kiran paid himself.
      yield* record(asha, spend("2026-02-13", "Misty Hills Homestay", "3 nights", 150_000, "Accommodation", hdfc))
      yield* record(asha, spend("2026-02-13", "Coorg Travels", "Bus", 22_000, "Transport", fronted(member("asha"))))
      yield* record(kiran, spend("2026-02-14", "Madikeri market", "Groceries", 6_500, "Food", fronted(member("kiran"))))
      // Kiran types the coffee estate tour as ₹45,000; it was ₹4,500.
      const typo = yield* record(kiran, spend("2026-02-15", "Honey Valley Estate", "Coffee tour", 45_000, "Activities", hdfc))
      yield* record(asha, spend("2026-02-16", "Kodava Kitchen", "Caterer", 48_000, "Food", hdfc))

      // Asha reverses the typo with a reason, and enters the tour again.
      const reversal = yield* asha.api.entries.reverse({
        params: { ...params, entryId: typo.id },
        headers: {},
        payload: { reason },
      })
      const corrected = yield* record(asha, spend("2026-02-15", "Honey Valley Estate", "Coffee tour", 4_500, "Activities", hdfc))

      // Kiran pays himself back for the groceries.
      yield* record(kiran, {
        _tag: "reimbursement",
        ...header("2026-02-20", "Kiran", "Groceries"),
        member: ref(member("kiran")),
        amount: rupees(6_500),
        paidFrom: hdfc,
      })

      // -------------------------------------------------------------------
      // Then the balances are the ones worked out by hand
      // -------------------------------------------------------------------
      const balances = yield* asha.api.ledgers.balances({ params })
      const handleOf = new Map<string, string>([...members].map(([handle, m]) => [m.id, handle]))
      const nonZero = <A extends { readonly amount: number }>(rows: ReadonlyArray<A>, key: (row: A) => string) =>
        Object.fromEntries(rows.filter((row) => row.amount !== 0).map((row) => [key(row), row.amount as number]))

      assert.deepStrictEqual(
        nonZero(balances.members, (b) => handleOf.get(b.memberId)!),
        inPaise(expectedMemberBalances),
      )
      assert.deepStrictEqual(nonZero(balances.accounts, (b) => b.account), inPaise(expectedAccounts))

      // And the suggested settlements clear every member: what each pays out
      // less what each receives is exactly what they owed, and no member is
      // left with a balance.
      const settled = new Map<string, number>()
      for (const { from, to, amount } of balances.settlements) {
        settled.set(handleOf.get(from)!, (settled.get(handleOf.get(from)!) ?? 0) + amount)
        settled.set(handleOf.get(to)!, (settled.get(handleOf.get(to)!) ?? 0) - amount)
      }
      assert.deepStrictEqual(Object.fromEntries(settled), inPaise(expectedMemberBalances))
      assert.isBelow(balances.settlements.length, Object.keys(expectedMemberBalances).length)

      // -------------------------------------------------------------------
      // And the insights behind the charts are the same sums (docs/spec.md,
      // Views): each source, category and holding is an account balance
      // above, and each member's net is their balance
      // -------------------------------------------------------------------
      const insights = yield* asha.api.ledgers.insights({ params })
      const accountOf = (account: string) => balances.accounts.find((b) => b.account === account)?.amount ?? 0
      for (const { source, amount } of insights.moneyIn) assert.strictEqual(amount, -accountOf(`Income:${source}`), source)
      for (const { category, amount } of insights.spending) {
        assert.strictEqual(amount, accountOf(`Expenses:${category}`), category)
      }
      assert.strictEqual(insights.held.bank, accountOf("Assets:Bank:hdfc"))
      assert.deepStrictEqual(
        Object.fromEntries(insights.members.filter((m) => m.net !== 0).map((m) => [handleOf.get(m.memberId)!, m.net])),
        nonZero(balances.members, (b) => handleOf.get(b.memberId)!),
      )
      // By hand: the story's money in, spending and what is left. The typo
      // and its reversal cancel, so Activities is the corrected ₹4,500.
      assert.deepStrictEqual(
        insights.moneyIn.map((s) => [s.source, s.amount]),
        [["Tickets", rupees(232_000)], ["Sponsorship", rupees(20_000)]],
      )
      assert.deepStrictEqual(
        insights.spending.map((c) => [c.category, c.amount]),
        [
          ["Accommodation", rupees(150_000)],
          ["Food", rupees(54_500)],
          ["Transport", rupees(22_000)],
          ["Activities", rupees(4_500)],
        ],
      )
      assert.deepStrictEqual(insights.totals, { moneyIn: rupees(252_000), spent: rupees(231_000), left: rupees(21_000) })
      assert.deepStrictEqual(insights.held, { bank: rupees(21_000), cash: 0 })
      // Members' debts and credits cancel (25,000 each way).
      assert.strictEqual(insights.owedByMembers, 0)
      assert.strictEqual(insights.other, 0)
      // The spending days of the retreat: homestay and bus, groceries, the
      // corrected tour, the caterer.
      assert.strictEqual(insights.overTime.unit, "day")
      assert.deepStrictEqual(insights.overTime.points.map((p) => [p.from, p.amount]), [
        ["2026-02-13", rupees(172_000)],
        ["2026-02-14", rupees(6_500)],
        ["2026-02-15", rupees(4_500)],
        ["2026-02-16", rupees(48_000)],
      ])
      // Paid against share: Asha paid her ticket and the bus; Kiran paid the
      // groceries and was paid back; Ravi paid ₹3,000 more than his ticket.
      const position = (handle: string) => {
        const m = insights.members.find((p) => p.memberId === member(handle).id)!
        return { paid: m.paid, share: m.share, net: m.net }
      }
      assert.deepStrictEqual(position("asha"), { paid: rupees(34_000), share: rupees(12_000), net: rupees(-22_000) })
      assert.deepStrictEqual(position("kiran"), { paid: 0, share: rupees(12_000), net: rupees(12_000) })
      assert.deepStrictEqual(position("ravi"), { paid: rupees(15_000), share: rupees(12_000), net: rupees(-3_000) })
      assert.deepStrictEqual(position("kavya"), { paid: rupees(8_000), share: rupees(8_000), net: 0 })
      assert.strictEqual(insights.members.length, 20)
      // 28 recorded and 1 reversal.
      assert.strictEqual(insights.entries, 29)

      // -------------------------------------------------------------------
      // And the export is the golden journal, and hledger agrees with it
      // -------------------------------------------------------------------
      const { journal } = yield* asha.api.ledgers.journal({ params })
      assert.strictEqual(journal, Scenario.golden("coorg.journal", journal))
      Scenario.hledgerCheck(journal)
      assert.deepStrictEqual(Scenario.hledgerBalances(journal), nonZero(balances.accounts, (b) => b.account))

      // -------------------------------------------------------------------
      // And the history shows who did each thing, and why the typo went
      // -------------------------------------------------------------------
      const history = yield* asha.api.spaces.history({ params: space, query: {} })
      const nameOf = (row: (typeof history)[number]) =>
        row.actor._tag === "user" ? { [asha.userId]: "Asha", [kiran.userId]: "Kiran" }[row.actor.userId] : row.actor._tag
      const done = new Map<string, number>()
      for (const row of history) {
        assert.strictEqual(row.status, "succeeded")
        const key = `${nameOf(row)} ${row.name}`
        done.set(key, (done.get(key) ?? 0) + 1)
      }
      assert.deepStrictEqual(Object.fromEntries(done), {
        // The event's creation and Kiran's claim are writes on the event too
        // (D40): they name it in their result. Opening the books, which the
        // creation ran nested, is one of the event's commands (D76), and so
        // is everything done in them.
        "Asha space.create": 1,
        "Asha ledger.open": 1,
        "Kiran invite.claim": 1,
        "Asha member.add": 19,
        "Asha role.grant": 1,
        "Asha invite.create": 1,
        // The charge, 19 payments, the sponsor, homestay, bus, caterer and
        // the corrected tour.
        "Asha entry.record": 25,
        // Groceries, the typo and his reimbursement.
        "Kiran entry.record": 3,
        "Asha entry.reverse": 1,
      })

      // The typo was Kiran's; the reversal was Asha's, with her reason.
      const resultId = (row: (typeof history)[number]) => (row.result as { readonly id?: string } | null)?.id
      assert.strictEqual(nameOf(history.find((row) => resultId(row) === typo.id)!), "Kiran")
      const reversed = history.find((row) => row.name === "entry.reverse")!
      assert.strictEqual(nameOf(reversed), "Asha")
      assert.deepInclude(reversed.input as object, { entryId: typo.id, reason })
      assert.strictEqual(resultId(reversed), reversal.id)
      assert.deepStrictEqual(
        { reverses: reversal.reversesId, reason: reversal.reason, seq: corrected.seq - reversal.seq },
        { reverses: typo.id, reason, seq: 1 },
      )

      // Self-approval (D51): each organizer is flagged on the money they are
      // party to and recorded themselves, and on nothing else.
      const payeeOf = (row: (typeof history)[number]) => (row.result as { readonly payee: string }).payee
      assert.sameDeepMembers(
        history.filter((row) => row.selfApproved).map((row) => [nameOf(row), payeeOf(row)]),
        [
          ["Asha", "Coorg retreat tickets"], // she is charged too
          ["Asha", "Asha"], // her own payment
          ["Asha", "Coorg Travels"], // the bus she paid
          ["Kiran", "Madikeri market"], // the groceries he paid
          ["Kiran", "Kiran"], // paying himself back
        ],
      )
    }))
})
