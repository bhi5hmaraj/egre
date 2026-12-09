// D32 and D54: an Idempotency-Key is any string the client sends. A long one
// (9000 random printable characters, well inside Node's header limit) passes
// the edge, then the btree index command_log_idempotency_unique cannot hold
// the row, and the write answers 500 instead of a 4xx or the write itself.
import { assert, layer } from "@effect/vitest"
import { Handle, Slug } from "@egre/domain"
import { Effect } from "effect"
import { App, Scenario } from "../scenarios/harness.ts"

// Deterministic, poorly compressible printable text.
const longKey = (length: number) => {
  let x = 123456789
  let key = ""
  for (let i = 0; i < length; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff
    key += String.fromCharCode(33 + (x % 90))
  }
  return key
}

layer(Scenario.layer, { excludeTestServices: true })("regression: long Idempotency-Key", (it) => {
  it.effect("a 9000-character key is answered with the write or a 4xx, never a 500", () =>
    Effect.gen(function* () {
      const app = yield* App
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
      const response = yield* Effect.promise(() =>
        fetch(`${app.origin}/v1/spaces/${space.id}/members`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: asha.authorization, "idempotency-key": longKey(9000) },
          body: JSON.stringify({ handle: Handle.make("kiran"), displayName: "Kiran", email: null }),
        }),
      )
      const body = yield* Effect.promise(() => response.text())
      assert.oneOf(response.status, [200, 422], `${response.status} ${body}\n${app.log().slice(-1500)}`)
    }))
})
