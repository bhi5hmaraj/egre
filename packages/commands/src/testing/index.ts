// Test harness: dispatch over a fresh database and a fresh OpenFGA store,
// with every service real (D65).
//
//   layer(commandsTestServers)("...", (it) => {
//     it.layer(commandsTestLayer(modules, { defaultModules }), { buildPerTest: true })((it) => {
//       it.effect("...", () => Effect.gen(function* () {
//         const dispatcher = yield* Dispatcher
//       }))
//     })
//   })
import { Authz } from "@egre/authz"
import { OpenFgaTest } from "@egre/authz/testing"
import { PgTestServer, TestDatabase } from "@egre/db/testing"
import { Email, UserId } from "@egre/domain"
import { Effect, Layer, Option, Schema } from "effect"
import { UserDirectory } from "../contract.ts"
import { Dispatcher } from "../dispatch.ts"
import type { EgreModule } from "../module.ts"

// Every test user signed up as <userId>@example.com: asha@example.com for
// the UserId "asha". An id that makes no valid address has no email. Every
// such address is verified (D81).
export const testEmailOf = (userId: UserId): Option.Option<Email> =>
  Schema.decodeUnknownOption(Email)(`${userId}@example.com`)

// The other way: <id>@example.com, in any case, is the user "<id>". An
// address at any other domain belongs to no one.
export const testUserWithEmail = (email: Email): Option.Option<UserId> => {
  const match = /^([^@]+)@example\.com$/.exec(email.toLowerCase())
  return match === null ? Option.none() : Schema.decodeUnknownOption(UserId)(match[1])
}

export const userDirectoryTest = Layer.succeed(
  UserDirectory,
  UserDirectory.of({
    emailOf: (userId) => Effect.succeed(testEmailOf(userId)),
    userWithEmail: (email) => Effect.succeed(testUserWithEmail(email)),
  }),
)

// The run's Postgres server and OpenFGA client. Build once per test file.
export const commandsTestServers = Layer.merge(PgTestServer.layer, OpenFgaTest.container)

// Dispatcher and AuthzOutbox, with the core's commands and the given
// modules', over a database cloned from the template, every core database
// service, real UUIDv7 ids, a new OpenFGA store with the model and the test
// UserDirectory. Build it per test. `options.defaultModules` are the
// modules a new space turns on when its creator names none, as the app says.
export const commandsTestLayer = (
  modules: ReadonlyArray<EgreModule>,
  options: { readonly defaultModules?: ReadonlyArray<string> } = {},
) =>
  Dispatcher.layer(modules, options).pipe(
    Layer.provideMerge(Layer.mergeAll(TestDatabase.layerWithServices, Authz.layerTest, userDirectoryTest)),
  )
