// Scenario: roles in two events (docs/testing.md, "3. Scenarios"; D46, D50).
//
// Given Asha is an admin of Kiran's Coorg retreat and a participant of
// Meera's Hampi trip, when she uses the same routes in each, then each event
// allows her exactly what her role there allows.
//
// What a participant may do today: nothing on these routes. The reads below
// need member detail or the full books, which participants of an event do
// not have; participant views come later.
import { assert, layer } from "@effect/vitest"
import { CalendarDate, Email, Handle, type LedgerId, Slug, type SpaceId, UserId } from "@egre/domain"
import { Effect } from "effect"
import { type Client, type Person, rupees, Scenario } from "./harness.ts"

// An event: its people are the space's, its money the ledger's.
interface Event {
  readonly spaceId: SpaceId
  readonly ledgerId: LedgerId
}

// A sample of routes, each as Asha's session calls it on one event.
const sample = (api: Client, { spaceId, ledgerId }: Event) => {
  const space = { spaceId }
  const params = { ledgerId }
  return {
    "list members": api.members.list({ params: space, responseMode: "response-only" }),
    "add a member": api.members.add({
      params: space,
      headers: {},
      payload: { handle: Handle.make("dev"), displayName: "Dev", email: null },
      responseMode: "response-only",
    }),
    "record a donation": api.entries.record({
      params,
      headers: {},
      payload: {
        form: {
          _tag: "donation",
          date: CalendarDate.make("2026-02-01"),
          payee: "A well-wisher",
          memo: "",
          source: "manual",
          sourceRef: null,
          amount: rupees(5_000),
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
    // An admin invite: open links are off (D48, D49), for admins too.
    "make an invite": api.invites.create({
      params: space,
      headers: {},
      payload: { kind: "admin", memberId: null, email: Email.make("someone@example.com") },
      responseMode: "response-only",
    }),
    "grant a role": api.roles.grant({
      params: space,
      headers: {},
      payload: { userId: UserId.make("someone"), role: "participant" },
      responseMode: "response-only",
    }),
  } as const
}

type Route = keyof ReturnType<typeof sample>

const statusesOn = (person: Person, event: Event) =>
  Effect.gen(function* () {
    const routes = sample(person.api, event)
    const result: Partial<Record<Route, number>> = {}
    for (const route of Object.keys(routes) as Array<Route>) result[route] = yield* Scenario.status(routes[route])
    return result
  })

// An event with its books open.
const newEvent = (owner: Person, slug: string, name: string) =>
  Effect.gen(function* () {
    const { space } = yield* owner.api.spaces.create({
      headers: {},
      payload: {
        kind: "event",
        slug: Slug.make(slug),
        name,
        handle: Handle.make(owner.name.toLowerCase()),
        displayName: owner.name,
      },
    })
    const ledger = yield* owner.api.ledgers.open({ headers: {}, payload: { spaceId: space.id } })
    return { spaceId: space.id, ledgerId: ledger.id }
  })

layer(Scenario.layer, { excludeTestServices: true })("Scenario: roles in two events", (it) => {
  it.effect("Asha is an admin in one event and a participant in another", () =>
    Effect.gen(function* () {
      const asha = yield* Scenario.signUp("Asha")
      const kiran = yield* Scenario.signUp("Kiran")
      const meera = yield* Scenario.signUp("Meera")

      // Given Kiran's Coorg retreat, where Kiran makes Asha an admin,
      const coorg = yield* newEvent(kiran, "coorg-2026", "Coorg retreat")
      yield* kiran.api.roles.grant({ params: { spaceId: coorg.spaceId }, headers: {}, payload: { userId: asha.userId, role: "admin" } })

      // and Meera's Hampi trip, where Asha claims the member Meera made for her.
      const hampi = yield* newEvent(meera, "hampi-2026", "Hampi trip")
      const member = yield* meera.api.members.add({
        params: { spaceId: hampi.spaceId },
        headers: {},
        payload: { handle: Handle.make("asha"), displayName: "Asha", email: null },
      })
      const invite = yield* meera.api.invites.create({
        params: { spaceId: hampi.spaceId },
        headers: {},
        payload: { kind: "member", memberId: member.id, email: null },
      })
      yield* asha.api.invites.claim({ headers: {}, payload: { token: invite.token } })

      // When Asha uses the same routes in each event, then in Coorg she may do
      // what an admin does, but not grant roles, which only an owner may;
      assert.deepStrictEqual(yield* statusesOn(asha, coorg), {
        "list members": 200,
        "add a member": 200,
        "record a donation": 200,
        "list entries": 200,
        "see balances": 200,
        "export the books": 200,
        "read the history": 200,
        "make an invite": 200,
        "grant a role": 403,
      })

      // and in Hampi, as a participant, she may do none of it.
      assert.deepStrictEqual(yield* statusesOn(asha, hampi), {
        "list members": 403,
        "add a member": 403,
        "record a donation": 403,
        "list entries": 403,
        "see balances": 403,
        "export the books": 403,
        "read the history": 403,
        "make an invite": 403,
        "grant a role": 403,
      })

      // And neither event was changed by what the other allowed: Hampi has no
      // entries and only Meera's and Asha's members; Coorg has the donation.
      const hampiEntries = yield* meera.api.entries.list({ params: { ledgerId: hampi.ledgerId }, query: {} })
      assert.lengthOf(hampiEntries, 0)
      const hampiMembers = yield* meera.api.members.list({ params: { spaceId: hampi.spaceId } })
      assert.deepStrictEqual(hampiMembers.map((m) => [m.handle as string, m.userId as string | null]), [["asha", asha.userId], ["meera", meera.userId]])
      const coorgEntries = yield* kiran.api.entries.list({ params: { ledgerId: coorg.ledgerId }, query: {} })
      assert.deepStrictEqual(coorgEntries.map((e) => e.kind), ["donation"])

      // And the history of each event records the roles Asha held there (D50).
      const rolesIn = (owner: Person, { spaceId }: Event) =>
        Effect.map(owner.api.spaces.history({ params: { spaceId }, query: {} }), (rows) =>
          rows.find((row) => row.actor._tag === "user" && row.actor.userId === asha.userId)?.roles)
      assert.sameMembers([...(yield* rolesIn(kiran, coorg))!], ["organizer", "treasurer"])
      assert.sameMembers([...(yield* rolesIn(meera, hampi))!], ["participant"])
    }))
})
