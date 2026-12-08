// Every UserId the brand accepts must get an answer from Authz: allowed, or
// Forbidden. Today a UserId with a space, ':' or '#' passes the brand, and
// OpenFGA's 400 turns `require` into a defect (a 500) instead of Forbidden.
import { AccountingObj } from "@egre/accounting"
import { Authz } from "@egre/authz"
import { OpenFgaTest } from "@egre/authz/testing"
import { LedgerId, UserId } from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { Effect, Exit, Schema } from "effect"

const ledger = LedgerId.make("00000000-0000-4000-8000-000000000201")

layer(OpenFgaTest.container, { timeout: "2 minutes" })("UserId and OpenFGA agree", (it) => {
  it.layer(Authz.layerTest, { buildPerTest: true })((it) => {
    for (const raw of ["a b", "a:b", "a#b", "x".repeat(600), "x".repeat(507), "é".repeat(507)]) {
      it.effect(`UserId ${JSON.stringify(raw.slice(0, 12))} (${raw.length} chars) is refused by the brand or answered by Authz`, () =>
        Effect.gen(function* () {
          const decoded = Schema.decodeUnknownExit(UserId)(raw)
          if (Exit.isFailure(decoded)) return
          const authz = yield* Authz
          const exit = yield* authz.require(decoded.value, "can_view_summary", AccountingObj.ledger(ledger)).pipe(
            Effect.catchTag("Forbidden", () => Effect.void),
            Effect.exit,
          )
          assert.isTrue(Exit.isSuccess(exit), `defect: ${String(exit).slice(0, 200)}`)
        }))
    }
  })
})
