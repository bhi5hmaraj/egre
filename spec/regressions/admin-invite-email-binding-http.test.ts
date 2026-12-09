// D48: an admin invite is "bound to one email address". Today invite.claim
// never compares the invite's email with the claimer's: anyone signed in who
// holds the token becomes an admin of the ledger, whatever their email.
import { assert, layer } from "@effect/vitest"
import { Email, Handle, Slug } from "@egre/domain"
import { Effect } from "effect"
import { Scenario } from "../scenarios/harness.ts"

layer(Scenario.layer, { excludeTestServices: true })("regression: admin invite email binding", (it) => {
  it.effect("an admin invite for meera@example.com is refused to ravi@example.com", () =>
    Effect.gen(function* () {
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
      const invite = yield* asha.api.invites.create({
        params: { spaceId: space.id },
        headers: {},
        payload: { kind: "admin", memberId: null, email: Email.make("meera@example.com") },
      })

      // Ravi got hold of the link (it was forwarded to him) and is signed in
      // as ravi@example.com.
      const ravi = yield* Scenario.signUp("Ravi")
      const response = yield* ravi.api.invites.claim({
        headers: {},
        payload: { token: invite.token },
        responseMode: "response-only",
      })
      const body = yield* response.text
      assert.oneOf(response.status, [403, 410], `claim answered ${response.status} ${body}`)

      // Meera, who signed in as meera@example.com, can still claim it: the
      // app reads her address from its users table.
      const meera = yield* Scenario.signUp("Meera")
      const claimed = yield* meera.api.invites.claim({ headers: {}, payload: { token: invite.token } })
      assert.strictEqual(claimed.spaceId, space.id)
    }))
})
