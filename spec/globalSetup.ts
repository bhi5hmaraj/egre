// vitest globalSetup (vitest.config.ts): one Postgres and one OpenFGA
// container serve the whole run. The Postgres template has the core's
// migrations and those of every module the app composes. Each sets an environment variable that the
// test workers read; the containers stop when the run ends, or Ryuk removes
// them if the run dies.
import { modules } from "@egre/api"
import { startOpenFga } from "@egre/authz/testing"
import { startPgTestServer } from "@egre/db/testing"
import { Effect, Exit, Scope } from "effect"

export default function setup(): Promise<() => Promise<void>> {
  const scope = Effect.runSync(Scope.make())
  return Effect.runPromise(
    Effect.all([startPgTestServer(modules), startOpenFga], { concurrency: 2 }).pipe(Scope.provide(scope)),
  ).then((variables) => {
    for (const [name, value] of variables) process.env[name] = value
    return () => Effect.runPromise(Scope.close(scope, Exit.void))
  })
}
