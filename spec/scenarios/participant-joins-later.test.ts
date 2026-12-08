// Scenario: a participant joins later (docs/testing.md, "3. Scenarios"; D47,
// D48, D50).
//
// Given Ravi's ticket and two payments are on the books before he has an
// account, when he signs up and claims his member link, then the member and
// its money are his, he holds participant in that event, and every admin
// route refuses him.
//
// Left out: what Ravi may then see (the summary, the expenses and his own
// statement). Participant views are not built yet, so today a participant is
// refused every read route as well; the routes below show that.
import { assert, layer } from "@effect/vitest"
import { CalendarDate, Handle, type LedgerId, Slug, type SpaceId, UserId } from "@egre/domain"
import { Effect } from "effect"
import { type Client, type Person, ref, rupees, Scenario } from "./harness.ts"

const day = (date: string) => ({ date: CalendarDate.make(date), memo: "", source: "manual", sourceRef: null }) as const

// The retreat: its people are the space's, its money the ledger's.
interface Retreat {
  readonly spaceId: SpaceId
  readonly ledgerId: LedgerId
}

// What Ravi's session gets from each route that only admins may use.
const adminRoutes = (api: Client, { spaceId, ledgerId }: Retreat) => {
  const space = { spaceId }
  const params = { ledgerId }
  return {
    "add a member": api.members.add({
      params: space,
      headers: {},
      payload: { handle: Handle.make("dev"), displayName: "Dev", email: null },
      responseMode: "response-only",
    }),
    "list members": api.members.list({ params: space, responseMode: "response-only" }),
    "record money": api.entries.record({
      params,
      headers: {},
      payload: {
        form: {
          _tag: "donation",
          ...day("2026-03-01"),
          payee: "A well-wisher",
          amount: rupees(1_000),
          receivedBy: { _tag: "Bank", name: Slug.make("hdfc") },
          income: "Donations",
        },
      },
      responseMode: "response-only",
    }),
    "list entries": api.entries.list({ params, query: {}, responseMode: "response-only" }),
    "see balances": api.ledgers.balances({ params, responseMode: "response-only" }),
    "export the books": api.ledgers.journal({ params, responseMode: "response-only" }),
    "read the history": api.spaces.history({ params: space, query: {}, responseMode: "response-only" }),
    "make an invite": api.invites.create({
      params: space,
      headers: {},
      payload: { kind: "open", memberId: null, email: null },
      responseMode: "response-only",
    }),
    "grant a role": api.roles.grant({
      params: space,
      headers: {},
      payload: { userId: UserId.make("someone"), role: "admin" },
      responseMode: "response-only",
    }),
  }
}

const statuses = (routes: ReturnType<typeof adminRoutes>) =>
  Effect.all(Object.fromEntries(Object.entries(routes).map(([name, call]) => [name, Scenario.status(call)])))

// The roles the command log recorded for Ravi's refused attempts to add a
// member, oldest first, as Asha reads the history.
const ravisRecordedRoles = (asha: Person, ravi: Person, spaceId: SpaceId) =>
  Effect.gen(function* () {
    const history = yield* asha.api.spaces.history({ params: { spaceId }, query: {} })
    return history
      .filter((row) => row.name === "member.add" && row.actor._tag === "user" && row.actor.userId === ravi.userId)
      .map((row) => ({ status: row.status, roles: [...row.roles] }))
      .reverse()
  })

layer(Scenario.layer, { excludeTestServices: true })("Scenario: a participant joins later", (it) => {
  it.effect("Ravi's payments, made before he signed up, are his once he claims his invite", () =>
    Effect.gen(function* () {
      // Given Asha's retreat, with Ravi on the books but not signed up.
      const asha = yield* Scenario.signUp("Asha")
      const { space } = yield* asha.api.spaces.create({
        headers: {},
        payload: {
          kind: "event",
          slug: Slug.make("coorg-2026"),
          name: "Coorg retreat",
          handle: Handle.make("asha"),
          displayName: "Asha",
        },
      })
      const ledger = yield* asha.api.ledgers.open({ headers: {}, payload: { spaceId: space.id } })
      const retreat = { spaceId: space.id, ledgerId: ledger.id }
      const params = { ledgerId: ledger.id }
      const ravisMember = yield* asha.api.members.add({
        params: { spaceId: space.id },
        headers: {},
        payload: { handle: Handle.make("ravi"), displayName: "Ravi", email: null },
      })
      assert.isNull(ravisMember.userId)

      // And his ₹12,000 ticket, and two payments of ₹5,000 and ₹4,000.
      const ravisRef = ref(ravisMember)
      const hdfc = { _tag: "Bank", name: Slug.make("hdfc") } as const
      yield* asha.api.entries.record({
        params,
        headers: {},
        payload: {
          form: { _tag: "charge", ...day("2026-01-05"), payee: "Tickets", lines: [{ member: ravisRef, amount: rupees(12_000) }] },
        },
      })
      for (const [date, amount] of [["2026-01-10", 5_000], ["2026-01-25", 4_000]] as const) {
        yield* asha.api.entries.record({
          params,
          headers: {},
          payload: {
            form: { _tag: "payment", ...day(date), payee: "Ravi", member: ravisRef, amount: rupees(amount), receivedBy: hdfc },
          },
        })
      }

      // When Ravi signs up with a password, before he claims anything,
      const ravi = yield* Scenario.signUp("Ravi")
      // then he is a stranger to the books.
      const before = yield* statuses(adminRoutes(ravi.api, retreat))
      for (const [route, status] of Object.entries(before)) assert.strictEqual(status, 403, route)

      // When Asha sends him his member link and he claims it,
      const invite = yield* asha.api.invites.create({
        params: { spaceId: space.id },
        headers: {},
        payload: { kind: "member", memberId: ravisMember.id, email: null },
      })
      const claimed = yield* ravi.api.invites.claim({ headers: {}, payload: { token: invite.token } })

      // then the member is his,
      assert.deepStrictEqual(claimed, { spaceId: space.id, memberId: ravisMember.id })
      const members = yield* asha.api.members.list({ params: { spaceId: space.id } })
      const linked = members.find((m) => m.handle === "ravi")!
      assert.strictEqual(linked.id, ravisMember.id)
      assert.strictEqual(linked.userId, ravi.userId)

      // and so is the money recorded before he signed up: ₹12,000 charged,
      // ₹9,000 paid, ₹3,000 still owed by the member he now is.
      const { members: balances } = yield* asha.api.ledgers.balances({ params })
      assert.deepStrictEqual(
        balances.filter((b) => b.memberId === linked.id).map((b) => [b.account, b.amount]),
        [["Assets:Members:ravi", rupees(3_000)]],
      )

      // And he holds participant in this event, and nothing more: every admin
      // route still answers 403.
      const after = yield* statuses(adminRoutes(ravi.api, retreat))
      for (const [route, status] of Object.entries(after)) assert.strictEqual(status, 403, route)

      // The command log kept the roles he held at each refused attempt
      // (D50): none before the claim, participant after it.
      assert.deepStrictEqual(yield* ravisRecordedRoles(asha, ravi, space.id), [
        { status: "failed", roles: [] },
        { status: "failed", roles: ["participant"] },
      ])
    }))
})
