import { Config, Effect, Option } from "effect"

// Railway sets these on every service it runs.
const railwayMarkers = ["RAILWAY_ENVIRONMENT_ID", "RAILWAY_ENVIRONMENT_NAME"] as const

// A switch meant for tests (EGRE_TEST_AUTH, EGRE_TEST_EXTRACTOR). main
// refuses it where people could reach it: with NODE_ENV=production, which
// the image sets; on Railway; and next to a live Clerk key.
export const refuseInProduction = (name: string) =>
  Effect.gen(function* () {
    const nodeEnv = yield* Config.String("NODE_ENV").pipe(Config.withDefault(""))
    let onRailway = false
    for (const marker of railwayMarkers) {
      if (Option.isSome(yield* Config.option(Config.String(marker)))) onRailway = true
    }
    const clerkKey = yield* Config.String("CLERK_SECRET_KEY").pipe(Config.withDefault(""))
    const where = nodeEnv === "production"
      ? "with NODE_ENV=production"
      : onRailway
      ? "on Railway"
      : clerkKey.startsWith("sk_live_")
      ? "next to a live Clerk key"
      : undefined
    if (where !== undefined) {
      return yield* Effect.die(new Error(`${name}=1 is for tests only; main refuses it ${where}`))
    }
    yield* Effect.logWarning(`${name}=1: test mode`)
  })
