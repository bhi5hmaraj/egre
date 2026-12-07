import { Context, Effect, Layer } from "effect"
import { uuidV7Unsafe } from "effect/crypto/SecureRandom"

// UUIDv7 ids for new rows (D32, D55). The database services take their ids
// from here, so tests can make them predictable.
//
// promote: D55 lists `Ids` as an application service. It lives here until
// the package that owns it exists.
export class Ids extends Context.Service<Ids, {
  readonly next: Effect.Effect<string>
}>()("egre/db/Ids") {
  static readonly layer = Layer.succeed(Ids, {
    next: Effect.sync(() => uuidV7Unsafe()),
  })

  // Ids that count up from 1 in a fixed UUIDv7 shape:
  // 00000000-0000-7000-8000-000000000001, ...002 and so on.
  static readonly layerTest = Layer.effect(
    Ids,
    Effect.sync(() => {
      let n = 0
      return {
        next: Effect.sync(() => {
          n += 1
          return `00000000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`
        }),
      }
    }),
  )
}
