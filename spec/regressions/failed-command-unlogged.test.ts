// contract.ts: "A failure of a write command after step 1 rolls back and
// writes a `failed` command log row in a separate transaction, so attempts
// are audited too." A NUL character passes every string schema, so the body's
// insert dies in Postgres (a defect, not InvalidInput), and the failed row
// dies the same way because its input column holds the same string. The
// attempt leaves no trace in the command log.
import { defaultModules, modules } from "@egre/api"
import { Dispatcher, memberAdd } from "@egre/commands"
import { commandsTestLayer, commandsTestServers } from "@egre/commands/testing"
import { Handle } from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { Cause, Effect, Exit, Option } from "effect"
import { asha, commandLogRows, createRetreat } from "../commands/fixtures.ts"

layer(commandsTestServers)("regression: every failed write is logged", (it) => {
  it.layer(commandsTestLayer(modules, { defaultModules }), { buildPerTest: true })((it) => {
    it.effect("member.add with a NUL in the display name is refused as InvalidInput, not a defect", () =>
      Effect.gen(function* () {
        const { space } = yield* createRetreat()
        const dispatcher = yield* Dispatcher
        const exit = yield* dispatcher
          .run(memberAdd, { spaceId: space.id, handle: Handle.make("ravi"), displayName: "Ra\u0000vi", email: null }, asha)
          .pipe(Effect.exit)
        const rows = yield* commandLogRows("member.add")
        console.log("exit:", String(exit).slice(0, 300), "member.add log rows:", rows.length)
        assert.isTrue(Exit.isFailure(exit))
        if (Exit.isFailure(exit)) assert.isFalse(Cause.hasDies(exit.cause), "a 500, not a typed InvalidInput")
        // The lead's decision 6 (slice-1-fix-commands): dispatch refuses NUL
        // in step 1 as InvalidInput, and invalid input is not logged, by
        // design (D36; contract.ts, step 1). So the expectation is a typed
        // InvalidInput and no row, where this test first asked for a failed
        // row. The failed row stays required for failures after step 1.
        assert.strictEqual(Option.getOrUndefined(Exit.findErrorOption(exit))?._tag, "InvalidInput")
        assert.strictEqual(rows.length, 0, "invalid input was logged")
      }))
  })
})
