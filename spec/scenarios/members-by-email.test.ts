// Scenario: members by email (D81; D47, D50, D79).
//
// Organizers track people by email before they have an account. Given
// Asha's event, when she adds a person with an email, then the person who
// signed in with that verified address is that member at once; a person who
// has not signed in yet becomes that member at their first sign-in, in any
// case of letters, and sees the event in their list without an invite link.
// Each link is a command in the event's history. Two members of one event
// never share an email. A person who is a member already is not linked a
// second time, and two first sign-ins at once link once.
import { assert, layer } from "@effect/vitest"
import { TestDatabase } from "@egre/db/testing"
import { Conflict, Email, Handle, type Member, Slug, UserActor } from "@egre/domain"
import { Effect } from "effect"
import { App, type Person, Scenario } from "./harness.ts"

const newEvent = (owner: Person, slug: string, name: string) =>
  owner.api.spaces.create({
    headers: {},
    payload: {
      kind: "event",
      slug: Slug.make(slug),
      name,
      handle: Handle.make(owner.name.toLowerCase()),
      displayName: owner.name,
    },
  })

const add = (organizer: Person, spaceId: Member["spaceId"], handle: string, email: string | null) =>
  organizer.api.members.add({
    params: { spaceId },
    headers: {},
    payload: { handle: Handle.make(handle), displayName: handle, email: email === null ? null : Email.make(email) },
  })

const names = (person: Person) => Effect.map(person.api.spaces.list(), (spaces) => spaces.map((s) => s.space.name))

const memberOf = (organizer: Person, spaceId: Member["spaceId"], handle: string) =>
  Effect.map(organizer.api.members.list({ params: { spaceId } }), (members) => members.find((m) => m.handle === handle))

// The history's rows of one command, oldest first.
const logged = (organizer: Person, spaceId: Member["spaceId"], name: string) =>
  Effect.map(
    organizer.api.spaces.history({ params: { spaceId }, query: {} }),
    (rows) => rows.filter((row) => row.name === name).reverse(),
  )

// GET /api/me, as the web app asks on every visit.
const me = (person: Person) =>
  Effect.gen(function* () {
    const { origin } = yield* App
    const response = yield* Effect.promise(() => fetch(`${origin}/api/me`, { headers: { authorization: person.authorization } }))
    assert.strictEqual(response.status, 200)
  })

layer(Scenario.layer, { excludeTestServices: true })("Scenario: members by email", (it) => {
  it.effect("a person who has signed in is the member at once, and sees the event", () =>
    Effect.gen(function* () {
      const asha = yield* Scenario.signUp("Asha")
      const meera = yield* Scenario.signUp("Meera")
      const coorg = yield* newEvent(asha, "coorg-2026", "Coorg retreat")
      assert.deepStrictEqual(yield* names(meera), [])

      const added = yield* add(asha, coorg.space.id, "meera", "meera@example.com")
      assert.strictEqual(added.userId, meera.userId)
      assert.deepStrictEqual(yield* names(meera), ["Coorg retreat"])
      // What claiming an invite gives: she is a participant, and no more.
      const view = yield* meera.api.spaces.get({ params: { spaceId: coorg.space.id } })
      assert.deepStrictEqual(view.roles, ["participant"])
      const refused = yield* Effect.flip(meera.api.members.list({ params: { spaceId: coorg.space.id } }))
      assert.strictEqual(refused._tag, "Forbidden")
      // One command did it: Asha's.
      const adds = yield* logged(asha, coorg.space.id, "member.add")
      assert.deepStrictEqual(adds.map((row) => [row.status, row.actor]), [["succeeded", new UserActor({ userId: asha.userId })]])
    }))

  it.effect("a person with no account yet is the member from their first sign-in, in any case of letters", () =>
    Effect.gen(function* () {
      const ravi = yield* Scenario.signUp("Ravi")
      const hampi = yield* newEvent(ravi, "hampi-2026", "Hampi trip")
      const added = yield* add(ravi, hampi.space.id, "neha", "Neha@Example.COM")
      assert.isNull(added.userId)

      const neha = yield* Scenario.signUp("Neha")
      assert.deepStrictEqual(yield* names(neha), ["Hampi trip"])
      assert.strictEqual((yield* memberOf(ravi, hampi.space.id, "neha"))?.userId, neha.userId)
      // The link is a command of Neha's in the trip's history (D40).
      const links = yield* logged(ravi, hampi.space.id, "member.link")
      assert.deepStrictEqual(
        links.map((row) => [row.status, row.actor, row.input]),
        [["succeeded", new UserActor({ userId: neha.userId }), { spaceId: hampi.space.id, memberId: added.id }]],
      )
      // Coming back links nothing more.
      yield* me(neha)
      assert.strictEqual((yield* logged(ravi, hampi.space.id, "member.link")).length, 1)
    }))

  it.effect("an organizer can add or change the email of a member who has not joined, not of one who has", () =>
    Effect.gen(function* () {
      const kiran = yield* Scenario.signUp("Kiran")
      const dev = yield* Scenario.signUp("Dev")
      const flat = yield* newEvent(kiran, "goa-2026", "Goa weekend")
      const member = yield* add(kiran, flat.space.id, "dev", null)
      assert.isNull(member.userId)

      const updated = yield* kiran.api.members.update({
        params: { spaceId: flat.space.id, memberId: member.id },
        headers: {},
        payload: { email: Email.make("DEV@example.com") },
      })
      assert.strictEqual(updated.email, "DEV@example.com")
      assert.strictEqual(updated.userId, dev.userId)
      assert.deepStrictEqual(yield* names(dev), ["Goa weekend"])

      const joined = yield* Effect.flip(kiran.api.members.update({
        params: { spaceId: flat.space.id, memberId: member.id },
        headers: {},
        payload: { email: null },
      }))
      assert.instanceOf(joined, Conflict)
    }))

  it.effect("two members of one event cannot share an email, in any case; two events can", () =>
    Effect.gen(function* () {
      const priya = yield* Scenario.signUp("Priya")
      const one = yield* newEvent(priya, "pune-2026", "Pune meetup")
      const two = yield* newEvent(priya, "ooty-2026", "Ooty hike")
      yield* add(priya, one.space.id, "arjun", "arjun@example.org")
      const twice = yield* Effect.flip(add(priya, one.space.id, "arjun-k", "ARJUN@example.org"))
      assert.instanceOf(twice, Conflict)
      const other = yield* add(priya, one.space.id, "divya", null)
      const changed = yield* Effect.flip(priya.api.members.update({
        params: { spaceId: one.space.id, memberId: other.id },
        headers: {},
        payload: { email: Email.make("Arjun@Example.org") },
      }))
      assert.instanceOf(changed, Conflict)
      // Another event may have the same person.
      assert.isNull((yield* add(priya, two.space.id, "arjun", "arjun@example.org")).userId)
    }))

  it.effect("a person who is a member already is not linked to a second member", () =>
    Effect.gen(function* () {
      const rahul = yield* Scenario.signUp("Rahul")
      const kavya = yield* Scenario.signUp("Kavya")
      const event = yield* newEvent(rahul, "mysore-2026", "Mysore fair")
      // Rahul is the owner's member; a second record with his email stays
      // unclaimed, and nothing fails.
      const second = yield* add(rahul, event.space.id, "rahul-2", "rahul@example.com")
      assert.isNull(second.userId)
      yield* me(rahul)
      assert.isNull((yield* memberOf(rahul, event.space.id, "rahul-2"))?.userId)
      assert.deepStrictEqual(yield* logged(rahul, event.space.id, "member.link"), [])

      // Kavya joins by invite first; then a member with her email stays
      // unclaimed too.
      const byInvite = yield* add(rahul, event.space.id, "kavya", null)
      const invite = yield* rahul.api.invites.create({
        params: { spaceId: event.space.id },
        headers: {},
        payload: { kind: "member", memberId: byInvite.id, email: null },
      })
      yield* kavya.api.invites.claim({ headers: {}, payload: { token: invite.token } })
      assert.isNull((yield* add(rahul, event.space.id, "kavya-2", "kavya@example.com")).userId)
    }))

  it.effect("first sign-ins at the same moment link the member once", () =>
    Effect.gen(function* () {
      const manoj = yield* Scenario.signUp("Manoj")
      const event = yield* newEvent(manoj, "wayanad-2026", "Wayanad camp")
      const added = yield* add(manoj, event.space.id, "zoe", "zoe@example.com")
      const zoes = yield* Effect.forEach(Array.from({ length: 6 }), () => Scenario.signUp("Zoe"), {
        concurrency: "unbounded",
      })
      assert.strictEqual(new Set(zoes.map((z) => z.userId)).size, 1)
      assert.strictEqual((yield* memberOf(manoj, event.space.id, "zoe"))?.userId, zoes[0]!.userId)
      const links = yield* logged(manoj, event.space.id, "member.link")
      assert.deepStrictEqual(links.map((row) => [row.status, row.input]), [[
        "succeeded",
        { spaceId: event.space.id, memberId: added.id },
      ]])
      assert.deepStrictEqual(yield* names(zoes[0]!), ["Wayanad camp"])
    }))

  // A member made before members by email, for a person who had signed in
  // already: their next visit (GET /api/me) links it.
  it.effect("a member a person missed is linked at their next visit", () =>
    Effect.gen(function* () {
      const asha = yield* Scenario.signUp("Asha")
      const arun = yield* Scenario.signUp("Arun")
      const event = yield* newEvent(asha, "kabini-2026", "Kabini stay")
      const db = yield* TestDatabase
      yield* db.asOwner((sql) =>
        sql`INSERT INTO members (id, space_id, handle, display_name, email)
          VALUES ('00000000-0000-7000-8000-0000000a0001', ${event.space.id}, 'arun', 'Arun', 'arun@example.com')`
      ).pipe(Effect.orDie)
      assert.deepStrictEqual(yield* names(arun), [])
      yield* me(arun)
      assert.deepStrictEqual(yield* names(arun), ["Kabini stay"])
      assert.strictEqual((yield* memberOf(asha, event.space.id, "arun"))?.userId, arun.userId)
    }))
})
