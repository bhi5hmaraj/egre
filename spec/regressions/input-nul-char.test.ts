// "A 500 on bad input instead of 422" (D54): Postgres text cannot hold U+0000.
// Every schema that takes a string (event name, display name, UserId) lets it
// through, so the insert fails inside dispatch and the edge answers 500.
import { assert, layer } from "@effect/vitest"
import { Handle, Slug } from "@egre/domain"
import { Effect } from "effect"
import { App, Scenario } from "../scenarios/harness.ts"

const post = (path: string, cookie: string, body: unknown) =>
  Effect.gen(function* () {
    const { origin } = yield* App
    const response = yield* Effect.promise(() =>
      fetch(`${origin}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify(body),
      }),
    )
    return `${response.status} ${yield* Effect.promise(() => response.text())}`
  })

layer(Scenario.layer, { excludeTestServices: true })("regression: NUL in input", (it) => {
  it.effect("a string with U+0000 is InvalidInput (422), not a 500", () =>
    Effect.gen(function* () {
      const asha = yield* Scenario.signUp("Asha")
      const { ledger } = yield* asha.api.events.create({
        headers: {},
        payload: { slug: Slug.make("coorg-2026"), name: "Coorg retreat", handle: Handle.make("asha"), displayName: "Asha" },
      })
      const answers = {
        "event.create name": yield* post("/v1/events", asha.cookie, {
          slug: "nul-event",
          name: "Coorg\u0000retreat",
          handle: "asha",
          displayName: "Asha",
        }),
        "member.add displayName": yield* post(`/v1/ledgers/${ledger.id}/members`, asha.cookie, {
          handle: "dev",
          displayName: "D\u0000ev",
          email: null,
        }),
        "role.grant userId": yield* post(`/v1/ledgers/${ledger.id}/roles`, asha.cookie, { userId: "\u0000", role: "admin" }),
      }
      const statuses = Object.fromEntries(Object.entries(answers).map(([what, answer]) => [what, answer.slice(0, 3)]))
      assert.deepStrictEqual(statuses, {
        "event.create name": "422",
        "member.add displayName": "422",
        "role.grant userId": "422",
      }, JSON.stringify(answers))
    }))
})
