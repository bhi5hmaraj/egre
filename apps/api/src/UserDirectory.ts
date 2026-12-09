// The UserDirectory the commands use (D48): a user's email, from Egre's own
// users table, which holds the verified primary email Clerk gave when the
// person first signed in (D79). The core does not know how people sign in;
// this is the app's side of that boundary.
import { UserDirectory } from "@egre/commands"
import type { UserId } from "@egre/domain"
import { Effect, Layer, Option } from "effect"
import { Users } from "./Users.ts"

export const userDirectoryLayer = Layer.effect(
  UserDirectory,
  Effect.gen(function* () {
    const users = yield* Users
    return UserDirectory.of({
      emailOf: (userId: UserId) => Effect.map(users.find(userId), Option.map((user) => user.email)),
    })
  }),
).pipe(Layer.provide(Users.layer))
