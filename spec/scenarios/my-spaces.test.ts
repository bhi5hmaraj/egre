// Scenario: my events (docs/testing.md, "3. Scenarios"; D7, D47, D50, D76).
//
// Given Asha's Coorg retreat and Kiran's flat, when each of them, and Meera,
// who has neither, ask for their spaces, then each sees only the spaces where
// they hold a role or are a claimed member, with the books each opened. A
// stranger who asks for a space by its id is refused, whether or not it
// exists. Reading changes nothing: the history does not grow.
import { assert, layer } from "@effect/vitest"
import { Handle, Slug, SpaceId } from "@egre/domain"
import { Effect } from "effect"
import { App, type Person, Scenario } from "./harness.ts"

const newSpace = (owner: Person, kind: "event" | "group", slug: string, name: string) =>
  owner.api.spaces.create({
    headers: {},
    payload: {
      kind,
      slug: Slug.make(slug),
      name,
      handle: Handle.make(owner.name.toLowerCase()),
      displayName: owner.name,
    },
  })

const names = (person: Person) =>
  Effect.map(person.api.spaces.list(), (spaces) => spaces.map((s) => s.space.name))

const statusOfGet = (person: Person, spaceId: SpaceId) =>
  Scenario.status(person.api.spaces.get({ params: { spaceId }, responseMode: "response-only" }))

layer(Scenario.layer, { excludeTestServices: true })("Scenario: my events", (it) => {
  it.effect("each person sees only their own spaces, and a stranger is refused another's", () =>
    Effect.gen(function* () {
      const asha = yield* Scenario.signUp("Asha")
      const kiran = yield* Scenario.signUp("Kiran")
      const meera = yield* Scenario.signUp("Meera")
      const ravi = yield* Scenario.signUp("Ravi")

      // Given Asha's retreat and Kiran's flat, each with its books.
      const coorg = yield* newSpace(asha, "event", "coorg-2026", "Coorg retreat")
      const flat = yield* newSpace(kiran, "group", "flat-12b", "Flat 12B")
      const coorgId = coorg.space.id

      // Each owner sees their one space, its books, and that they own it.
      const ashas = yield* asha.api.spaces.list()
      assert.deepStrictEqual(ashas.map((s) => s.space.id), [coorgId])
      assert.include(ashas[0]!.roles, "owner")
      assert.strictEqual(ashas[0]!.modules.accounting?.id, Scenario.booksOf(coorg).id)
      assert.deepStrictEqual(yield* names(kiran), ["Flat 12B"])
      // Meera holds nothing anywhere, so she sees nothing.
      assert.deepStrictEqual(yield* names(meera), [])

      // One space by its id: the same view as in the list.
      const one = yield* asha.api.spaces.get({ params: { spaceId: coorgId } })
      assert.deepStrictEqual(one, ashas[0])

      // A stranger is refused another's space, and one that does not exist,
      // with the same status, so the id tells them nothing.
      assert.strictEqual(yield* statusOfGet(kiran, coorgId), 403)
      assert.strictEqual(yield* statusOfGet(meera, coorgId), 403)
      assert.strictEqual(yield* statusOfGet(meera, SpaceId.make("00000000-0000-7000-8000-00000000abcd")), 403)

      // A role alone is enough: Kiran makes Meera an admin of the flat.
      yield* kiran.api.roles.grant({
        params: { spaceId: flat.space.id },
        headers: {},
        payload: { userId: meera.userId, role: "admin" },
      })
      assert.deepStrictEqual(yield* names(meera), ["Flat 12B"])
      assert.include((yield* meera.api.spaces.get({ params: { spaceId: flat.space.id } })).roles, "organizer")

      // A claimed member is enough too: Ravi claims the member Asha made.
      const member = yield* asha.api.members.add({
        params: { spaceId: coorgId },
        headers: {},
        payload: { handle: Handle.make("ravi"), displayName: "Ravi", email: null },
      })
      assert.deepStrictEqual(yield* names(ravi), [])
      const invite = yield* asha.api.invites.create({
        params: { spaceId: coorgId },
        headers: {},
        payload: { kind: "member", memberId: member.id, email: null },
      })
      yield* ravi.api.invites.claim({ headers: {}, payload: { token: invite.token } })
      assert.deepStrictEqual(yield* names(ravi), ["Coorg retreat"])
      assert.strictEqual(yield* statusOfGet(ravi, coorgId), 200)
      // Ravi is in the retreat, not the flat.
      assert.strictEqual(yield* statusOfGet(ravi, flat.space.id), 403)

      // The newest space comes first.
      const second = yield* newSpace(asha, "group", "goa-2027", "Goa 2027")
      assert.deepStrictEqual(yield* names(asha), ["Goa 2027", "Coorg retreat"])
      assert.strictEqual(second.space.name, "Goa 2027")

      // Reads are not commands: the history does not grow.
      const before = yield* asha.api.spaces.history({ params: { spaceId: coorgId }, query: {} })
      yield* asha.api.spaces.list()
      yield* asha.api.spaces.get({ params: { spaceId: coorgId } })
      const after = yield* asha.api.spaces.history({ params: { spaceId: coorgId }, query: {} })
      assert.strictEqual(after.length, before.length)

      // Without a session, there is no list.
      const { origin } = yield* App
      const anonymous = yield* Effect.promise(() => fetch(`${origin}/v1/spaces`))
      assert.strictEqual(anonymous.status, 401)
    }))
})
