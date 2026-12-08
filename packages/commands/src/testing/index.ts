// Test harness: dispatch over a fresh database and a fresh OpenFGA store,
// with every service real (D65).
//
//   layer(commandsTestServers)("...", (it) => {
//     it.layer(commandsTestLayer, { buildPerTest: true })((it) => {
//       it.effect("...", () => Effect.gen(function* () {
//         const dispatcher = yield* Dispatcher
//       }))
//     })
//   })
import { Authz } from "@egre/authz"
import { OpenFgaTest } from "@egre/authz/testing"
import { PgTestServer, TestDatabase } from "@egre/db/testing"
import { Layer } from "effect"
import { Dispatcher } from "../dispatch.ts"

// The run's Postgres server and OpenFGA client. Build once per test file.
export const commandsTestServers = Layer.merge(PgTestServer.layer, OpenFgaTest.container)

// Dispatcher and AuthzOutbox, over a database cloned from the template, every
// database service, real UUIDv7 ids and a new OpenFGA store with the model.
// Build it per test.
export const commandsTestLayer = Dispatcher.layer.pipe(
  Layer.provideMerge(Layer.merge(TestDatabase.layerWithServices, Authz.layerTest)),
)
