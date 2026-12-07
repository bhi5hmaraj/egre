// Optional vitest globalSetup: one OpenFGA container for the whole run.
//
// Add it to vitest.config.ts (`globalSetup: ["packages/authz/src/testing/globalSetup.ts"]`).
// It sets EGRE_OPENFGA_URL, which OpenFgaTest.container then uses instead of
// starting a container per test file. Without it, each file starts its own.
import { Effect, Exit, Scope } from "effect"
import { startOpenFga } from "./index.ts"

export default function setup(): Promise<() => Promise<void>> {
  if (process.env["EGRE_OPENFGA_URL"] !== undefined) return Promise.resolve(() => Promise.resolve())
  const scope = Effect.runSync(Scope.make())
  return Effect.runPromise(Scope.provide(startOpenFga, scope)).then((apiUrl) => {
    process.env["EGRE_OPENFGA_URL"] = apiUrl
    return () => Effect.runPromise(Scope.close(scope, Exit.void))
  })
}
