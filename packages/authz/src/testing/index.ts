// Test harness: a real OpenFGA in a container, and a fresh store with the
// model written to it for each test (docs/testing.md).
//
//   layer(OpenFgaTest.container)("...", (it) => {
//     it.layer(Authz.layerTest, { buildPerTest: true })((it) => {
//       it.effect("...", () => Effect.gen(function* () {
//         const authz = yield* Authz
//       }))
//     })
//   })
//
// One OpenFGA container serves the whole run: spec/globalSetup.ts starts it
// and sets EGRE_OPENFGA_URL. A developer may point that variable at an
// OpenFGA they run by hand.
import { Config, Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { GenericContainer, Wait } from "testcontainers"
import { Authz } from "../Authz.ts"
import { OpenFga } from "../OpenFga.ts"

// Pinned, so every run and CI test against the same server.
export const openFgaImage = "openfga/openfga:v1.23.0"
const apiPort = 8080
const apiUrlVariable = "EGRE_OPENFGA_URL"

// Starts OpenFGA with the in-memory datastore for the scope. Returns the
// variable that OpenFgaTest.container reads, and its value.
export const startOpenFga = Effect.acquireRelease(
  Effect.tryPromise(() =>
    new GenericContainer(openFgaImage)
      .withCommand(["run", "--datastore-engine", "memory"])
      .withExposedPorts(apiPort)
      .withWaitStrategy(Wait.forHttp("/healthz", apiPort).forStatusCode(200))
      .withStartupTimeout(60_000)
      .start()
  ),
  (container) => Effect.promise(() => container.stop()),
).pipe(
  Effect.map((container) => [apiUrlVariable, `http://${container.getHost()}:${container.getMappedPort(apiPort)}`] as const),
  Effect.orDie,
)

export const OpenFgaTest = {
  // An OpenFga client for the run's server.
  container: Layer.unwrap(
    Effect.gen(function* () {
      const apiUrl = yield* Config.String(apiUrlVariable).pipe(Effect.orDie)
      return OpenFga.layerAt({ apiUrl })
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer)),

  // A fresh store with the model, for one test. The same as Authz.layerTest.
  store: Authz.layerTest,
} as const
