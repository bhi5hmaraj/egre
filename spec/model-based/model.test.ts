// Layer 2 (D62-D64, docs/testing.md "2. Model-based tests"): random sequences
// of real commands, run by random actors through dispatch against the real
// Postgres and OpenFGA, agree with the reference model in spec/model after
// every step.
//
// The runs go in batches of 10, each with its own seed: `seed`, `seed + 1`,
// and so on. After `minRuns` runs, batches go on only while the coverage
// check still misses something, up to `maxRuns`. A failure prints the seed
// and path of its batch: replay it with EGRE_MODEL_SEED, and save it in
// spec/regressions/model-seeds.ts. EGRE_NIGHTLY=1 runs many more sequences.
import { commandsTestServers } from "@egre/commands/testing"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import fc from "fast-check"
import { Coverage, modelProperty, type Servers } from "./harness.ts"

const nightly = process.env.EGRE_NIGHTLY === "1"
const minRuns = Number(process.env.EGRE_MODEL_RUNS ?? (nightly ? 500 : 30))
// AI import's commands need two steps before they can run, and take a share
// of every sequence, so rare outcomes take more runs to reach than before.
const maxRuns = Math.max(minRuns, nightly ? 1000 : 300)
const maxCommands = nightly ? 80 : 50
const batch = 10
// A failing run is shrunk for at most this long; then the shortest sequence
// found so far is printed. Each shrinking step replays a whole sequence on a
// fresh database, so shrinking is slow.
const shrinkFor = Number(process.env.EGRE_MODEL_SHRINK_MS ?? 5 * 60_000)
const seed = process.env.EGRE_MODEL_SEED === undefined
  ? Math.floor(Math.random() * 2 ** 31)
  : Number(process.env.EGRE_MODEL_SEED)

layer(commandsTestServers, { timeout: "2 minutes" })("model-based", (it) => {
  it.effect(
    "random command sequences agree with the model after every step",
    () =>
      Effect.gen(function* () {
        console.log(`model-based: seed ${seed}, at least ${minRuns} runs of up to ${maxCommands} commands`)
        const servers = yield* Effect.context<Servers>()
        const coverage = new Coverage()
        const started = Date.now()
        let runs = 0
        while (runs < minRuns || (coverage.missing().length > 0 && runs < maxRuns)) {
          const parameters = {
            seed: seed + runs / batch,
            numRuns: batch,
            plugins: [fc.interruptAfterTimeLimit(shrinkFor)],
          }
          yield* Effect.promise(() => fc.assert(modelProperty(servers, coverage, { maxCommands }), parameters))
          runs += batch
        }
        console.log(
          `model-based: ${runs} runs, ${coverage.steps} steps in ${((Date.now() - started) / 1000).toFixed(1)} s`,
        )
        // Every command must be both allowed and refused, and reach its
        // expected errors, somewhere in the runs (D64).
        assert.deepStrictEqual(coverage.missing(), [], `never reached in ${runs} runs from seed ${seed}`)
      }),
    nightly ? 2 * 60 * 60_000 : 20 * 60_000,
  )
})
