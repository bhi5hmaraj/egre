// Scenario: the organizer is also a participant (docs/testing.md,
// "3. Scenarios"; D50, D51).
//
// Given Asha owns the books of a retreat she also attended, when she records
// money she is party to, then the entry and the command log flag it as
// self-approved; money she is not party to, or that another admin records
// for her, is not flagged.
//
// Left out: Asha's own statement as a participant. Participant statements are
// not built yet; she sees the full books as the owner.
import { Category, type EntryForm } from "@egre/accounting"
import { assert, layer } from "@effect/vitest"
import { CalendarDate, Handle, Slug } from "@egre/domain"
import { Effect } from "effect"
import { ref, rupees, Scenario } from "./harness.ts"

const header = (date: string, payee: string) =>
  ({ date: CalendarDate.make(date), payee, memo: "", source: "manual", sourceRef: null }) as const
const hdfc = { _tag: "Bank", name: Slug.make("hdfc") } as const

layer(Scenario.layer, { excludeTestServices: true })("Scenario: the organizer is also a participant", (it) => {
  it.effect("Asha's own spend and reimbursement are flagged self-approved, in the entry and in the history", () =>
    Effect.gen(function* () {
      // Given Asha's Wayanad weekend, which she attended, with Meera on the
      // books and Kiran as a second admin.
      const asha = yield* Scenario.signUp("Asha")
      const kiran = yield* Scenario.signUp("Kiran")
      const { space: weekend, member: ashaMember } = yield* asha.api.spaces.create({
        headers: {},
        payload: {
          kind: "event",
          slug: Slug.make("wayanad-2026"),
          name: "Wayanad weekend",
          handle: Handle.make("asha"),
          displayName: "Asha",
        },
      })
      const ledger = yield* asha.api.ledgers.open({ headers: {}, payload: { spaceId: weekend.id } })
      const space = { spaceId: weekend.id }
      const params = { ledgerId: ledger.id }
      const meera = yield* asha.api.members.add({
        params: space,
        headers: {},
        payload: { handle: Handle.make("meera"), displayName: "Meera", email: null },
      })
      yield* asha.api.roles.grant({ params: space, headers: {}, payload: { userId: kiran.userId, role: "admin" } })

      const record = (by: typeof asha, form: EntryForm) =>
        Effect.map(by.api.entries.record({ params, headers: {}, payload: { form } }), (entry) => entry.selfApproved)

      // When Asha records the jeep she paid for herself, she is a party.
      const jeep = yield* record(asha, {
        _tag: "spend",
        ...header("2026-03-07", "Jeep hire"),
        amount: rupees(3_500),
        category: Category.make("Transport"),
        subcategory: null,
        paidBy: { _tag: "Fronted", member: ref(ashaMember) },
      })
      // When she pays herself back from the bank, she is a party again.
      const payBack = yield* record(asha, {
        _tag: "reimbursement",
        ...header("2026-03-09", "Asha"),
        member: ref(ashaMember),
        amount: rupees(3_500),
        paidFrom: hdfc,
      })
      // When she records Meera's payment, Meera is the only party.
      const meerasPayment = yield* record(asha, {
        _tag: "payment",
        ...header("2026-03-01", "Meera"),
        member: ref(meera),
        amount: rupees(6_000),
        receivedBy: hdfc,
      })
      // When Kiran, not Asha, pays Asha back for the firewood she bought.
      yield* record(asha, {
        _tag: "spend",
        ...header("2026-03-07", "Firewood"),
        amount: rupees(800),
        category: Category.make("Food"),
        subcategory: null,
        paidBy: { _tag: "Fronted", member: ref(ashaMember) },
      })
      const kiranPaysAsha = yield* record(kiran, {
        _tag: "reimbursement",
        ...header("2026-03-09", "Asha"),
        member: ref(ashaMember),
        amount: rupees(800),
        paidFrom: hdfc,
      })

      // Then each entry says whether its poster approved their own money.
      assert.deepStrictEqual(
        { jeep, payBack, meerasPayment, kiranPaysAsha },
        { jeep: true, payBack: true, meerasPayment: false, kiranPaysAsha: false },
      )

      // And the books keep the flag: entry.list shows it for every entry.
      const entries = yield* asha.api.entries.list({ params, query: {} })
      assert.deepStrictEqual(
        entries.map((e) => [e.payee, e.selfApproved]),
        [["Jeep hire", true], ["Asha", true], ["Meera", false], ["Firewood", true], ["Asha", false]],
      )

      // And the command log flags the same commands, and records that Asha
      // held both the owner's and the participant's roles when she did (D50).
      const history = yield* asha.api.spaces.history({ params: space, query: {} })
      const recorded = history.filter((row) => row.name === "entry.record").reverse()
      assert.deepStrictEqual(
        recorded.map((row) => [row.actor._tag === "user" ? row.actor.userId : null, row.selfApproved]),
        [
          [asha.userId, true],
          [asha.userId, true],
          [asha.userId, false],
          [asha.userId, true],
          [kiran.userId, false],
        ],
      )
      assert.includeMembers([...recorded[0]!.roles], ["owner", "participant"])
      assert.notInclude([...recorded[4]!.roles], "participant")
    }))
})
