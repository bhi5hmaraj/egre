// The Dispatcher that main runs: every command of the core and the modules
// (D36, D76), plus the background drain of the permission outbox (D31) and
// the AI import worker (D9), with the users' emails from Better Auth (D48).
// Needs AuthConfig. Edge tests use the fake in test-support instead.
import { Extractor, Imports, ImportWorker } from "@egre/accounting"
import { AuthzOutbox, Dispatcher } from "@egre/commands"
import { Config, Effect, Layer } from "effect"
import { defaultModules, modules } from "./catalog.ts"
import { userDirectoryLayer } from "./UserDirectory.ts"

// Gemini reads uploaded PDFs, with GEMINI_API_KEY (D78). EGRE_TEST_EXTRACTOR=1
// swaps in canned rows for the e2e tests; production refuses to start with it.
export const extractorLayer = Layer.unwrap(
  Effect.gen(function* () {
    const test = yield* Config.Boolean("EGRE_TEST_EXTRACTOR").pipe(Config.withDefault(false))
    if (!test) return Extractor.layer
    const env = yield* Config.String("NODE_ENV").pipe(Config.withDefault("development"))
    if (env === "production") return yield* Effect.die(new Error("EGRE_TEST_EXTRACTOR=1 is for tests; unset it in production"))
    yield* Effect.logWarning("EGRE_TEST_EXTRACTOR=1: AI import returns canned rows")
    return Extractor.layerTest
  }),
)

const importWorkerLayer = ImportWorker.layerBackground.pipe(
  Layer.provide(ImportWorker.layer),
  Layer.provide(Layer.merge(Imports.layer, extractorLayer)),
)

export const dispatcherLayer = Layer.merge(AuthzOutbox.layerBackground, importWorkerLayer).pipe(
  Layer.provideMerge(Dispatcher.layer(modules, { defaultModules })),
  Layer.provide(userDirectoryLayer),
)
