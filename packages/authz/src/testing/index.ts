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
// The container starts once for each test file. When EGRE_OPENFGA_URL is set,
// for example by ./globalSetup.ts or by a developer running OpenFGA by hand,
// that server is used instead and no container starts.
import { Config, Effect, Layer, Option, Schema } from "effect"
import { FetchHttpClient } from "effect/http"
import { GenericContainer, type StartedTestContainer, Wait } from "testcontainers"
import { Authz } from "../Authz.ts"
import { OpenFga } from "../OpenFga.ts"

export const openFgaImage = "openfga/openfga:latest"
const apiPort = 8080

export class ContainerFailed extends Schema.TaggedError<ContainerFailed>()("ContainerFailed", {
  cause: Schema.Defect(),
}) {}

// Start OpenFGA with the in-memory datastore and return its HTTP address.
// The container stops when the scope closes.
export const startOpenFga = Effect.acquireRelease(
  Effect.tryPromise({
    try: () =>
      new GenericContainer(openFgaImage)
        .withCommand(["run", "--datastore-engine", "memory"])
        .withExposedPorts(apiPort)
        .withWaitStrategy(Wait.forHttp("/healthz", apiPort).forStatusCode(200))
        .withStartupTimeout(60_000)
        .start(),
    catch: (cause) => new ContainerFailed({ cause }),
  }),
  (container: StartedTestContainer) =>
    Effect.tryPromise({ try: () => container.stop(), catch: (cause) => new ContainerFailed({ cause }) }).pipe(
      Effect.ignore,
    ),
).pipe(
  Effect.map((container) => `http://${container.getHost()}:${container.getMappedPort(apiPort)}`),
  Effect.orDie,
)

export const OpenFgaTest = {
  // An OpenFga client for a server shared by the tests of one file.
  container: Layer.unwrap(
    Effect.gen(function* () {
      const given = yield* Config.option(Config.String("EGRE_OPENFGA_URL")).pipe(Effect.orDie)
      const apiUrl = Option.isSome(given) ? given.value : yield* startOpenFga
      return OpenFga.layerAt({ apiUrl })
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer)),

  // A fresh store with the model, for one test. The same as Authz.layerTest.
  store: Authz.layerTest,
} as const
