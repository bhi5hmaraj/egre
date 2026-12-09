// Replays every saved failure of the model-based test (spec/regressions/model-seeds.ts).
import { commandsTestServers } from "@egre/commands/testing"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import fc from "fast-check"
import { Coverage, modelProperty, type Servers } from "../model-based/harness.ts"
import { modelSeeds } from "./model-seeds.ts"

layer(commandsTestServers, { timeout: "2 minutes" })("regression: saved model-based failures", (it) => {
  it("each saved failure says why it is kept and can be replayed", () => {
    for (const saved of modelSeeds) {
      assert.isAbove(saved.why.length, 0)
      assert.isTrue(Number.isInteger(saved.seed) && saved.path.length > 0 && saved.maxCommands > 0, saved.why)
    }
  })

  for (const saved of modelSeeds) {
    it.effect(
      saved.why,
      () =>
        Effect.gen(function* () {
          const servers = yield* Effect.context<Servers>()
          const options = {
            maxCommands: saved.maxCommands,
            ...(saved.replayPath === undefined ? {} : { replayPath: saved.replayPath }),
          }
          yield* Effect.promise(() =>
            fc.assert(modelProperty(servers, new Coverage(), options), {
              seed: saved.seed,
              path: saved.path,
              endOnFailure: true,
            })
          )
        }),
      120_000,
    )
  }
})
