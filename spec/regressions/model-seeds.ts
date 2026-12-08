// Failures of the model-based test (spec/model-based), saved so that every
// run replays them (docs/testing.md, "Shrinking, seeds and coverage"; D66).
// Copy `seed` and `path` from fast-check's report, and `replayPath` from the
// /*replayPath="..."*/ comment after the counterexample, if there is one.
// `maxCommands` is the value the failing run used. Never delete an entry.
export interface ModelSeed {
  readonly why: string
  readonly seed: number
  readonly path: string
  readonly replayPath?: string
  readonly maxCommands: number
}

export const modelSeeds: ReadonlyArray<ModelSeed> = []
