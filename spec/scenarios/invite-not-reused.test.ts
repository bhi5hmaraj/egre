// Scenario: an invite cannot be reused (docs/testing.md, "3. Scenarios"; D48).
//
// Given member links for Ravi, Meera and Dev, when Ravi's link is claimed
// twice, Meera's is revoked and Dev's has expired, then each claim fails with
// InviteUnusable and its own reason, as HTTP 410.
//
// Expiry: the clock of a running process cannot be moved through HTTP, so the
// scenario ages Dev's link instead. As the database owner it sets the link's
// expires_at to a minute ago; the app then compares it with its own clock as
// it would 30 days on.
import { assert, layer } from "@effect/vitest"
import { TestDatabase } from "@egre/db/testing"
import { Handle, type InviteId, Slug } from "@egre/domain"
import { Effect } from "effect"
import { type Person, Scenario } from "./harness.ts"

// A claim of this token as the person, with the HTTP status and the body the
// app answers.
const claim = (person: Person, token: string) =>
  Effect.gen(function* () {
    const response = yield* person.api.invites.claim({ headers: {}, payload: { token }, responseMode: "response-only" })
    return { status: response.status, body: yield* response.json }
  })

const expireNow = (inviteId: InviteId) =>
  Effect.gen(function* () {
    const db = yield* TestDatabase
    yield* db.asOwner((sql) => sql`UPDATE invites SET expires_at = now() - interval '1 minute' WHERE id = ${inviteId}`)
  }).pipe(Effect.orDie)

layer(Scenario.layer, { excludeTestServices: true })("Scenario: an invite cannot be reused", (it) => {
  it.effect("a second claim, a revoked invite and an expired invite each fail with their own reason", () =>
    Effect.gen(function* () {
      // Given Asha's retreat with a member link each for Ravi, Meera and Dev.
      const asha = yield* Scenario.signUp("Asha")
      // Invites are the space's: the retreat needs no books for them.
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
      const params = { spaceId: space.id }
      const linkFor = (handle: string) =>
        Effect.gen(function* () {
          const member = yield* asha.api.members.add({
            params,
            headers: {},
            payload: { handle: Handle.make(handle), displayName: handle, email: null },
          })
          return yield* asha.api.invites.create({ params, headers: {}, payload: { kind: "member", memberId: member.id, email: null } })
        })
      const forRavi = yield* linkFor("ravi")
      const forMeera = yield* linkFor("meera")
      const forDev = yield* linkFor("dev")
      const ravi = yield* Scenario.signUp("Ravi")
      const meera = yield* Scenario.signUp("Meera")
      const dev = yield* Scenario.signUp("Dev")

      // When Ravi claims his link, it works once.
      assert.strictEqual((yield* claim(ravi, forRavi.token)).status, 200)

      // Then a second claim fails, by Ravi or by anyone who got hold of it.
      const claimedReply = { status: 410, body: { _tag: "InviteUnusable", reason: "claimed" } }
      assert.deepStrictEqual(yield* claim(ravi, forRavi.token), claimedReply)
      assert.deepStrictEqual(yield* claim(meera, forRavi.token), claimedReply)

      // When Asha revokes Meera's link before Meera uses it, then Meera's
      // claim fails as revoked.
      yield* asha.api.invites.revoke({ params: { ...params, inviteId: forMeera.inviteId }, headers: {} })
      assert.deepStrictEqual(yield* claim(meera, forMeera.token), {
        status: 410,
        body: { _tag: "InviteUnusable", reason: "revoked" },
      })

      // When Dev's link has expired, then Dev's claim fails as expired.
      yield* expireNow(forDev.inviteId)
      assert.deepStrictEqual(yield* claim(dev, forDev.token), {
        status: 410,
        body: { _tag: "InviteUnusable", reason: "expired" },
      })

      // And a token that was never issued is unknown.
      assert.deepStrictEqual(yield* claim(dev, "not-a-real-token"), {
        status: 410,
        body: { _tag: "InviteUnusable", reason: "unknown" },
      })

      // And only Ravi's member was linked: Meera and Dev are still unclaimed.
      const members = yield* asha.api.members.list({ params })
      assert.deepStrictEqual(
        members.map((m) => [m.handle, m.userId]),
        [["asha", asha.userId], ["dev", null], ["meera", null], ["ravi", ravi.userId]],
      )

      // And a claimed link cannot be revoked after the fact.
      const revokeClaimed = yield* asha.api.invites.revoke({
        params: { ...params, inviteId: forRavi.inviteId },
        headers: {},
        responseMode: "response-only",
      })
      assert.strictEqual(revokeClaimed.status, 409)
    }))
})
