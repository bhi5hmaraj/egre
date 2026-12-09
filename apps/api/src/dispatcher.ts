// The Dispatcher that main runs: every command of the core and the modules
// (D36, D76), plus the background drain of the permission outbox (D31) and
// the AI import worker (D9), with the users' emails from Egre's users table
// (D48, D79). Edge tests use the fake in test-support instead.
import { Extractor, Imports, ImportWorker } from "@egre/accounting"
import { AuthzOutbox, Dispatcher } from "@egre/commands"
import { Config, Effect, Layer } from "effect"
import { defaultModules, modules } from "./catalog.ts"
import { refuseInProduction } from "./testMode.ts"
import { userDirectoryLayer } from "./UserDirectory.ts"

// Gemini reads uploaded PDFs and spreadsheets, with GEMINI_API_KEY (D78,
// D80). EGRE_TEST_EXTRACTOR=1
// swaps in canned rows for the e2e tests; production refuses to start with it.
export const extractorLayer = Layer.unwrap(
  Effect.gen(function* () {
    const test = yield* Config.Boolean("EGRE_TEST_EXTRACTOR").pipe(Config.withDefault(false))
    if (!test) return Extractor.layer
    yield* refuseInProduction("EGRE_TEST_EXTRACTOR")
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
