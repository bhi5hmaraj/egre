// Egre's users and the sign-in identities linked to them (D79). Egre keeps
// its own user ids; the sign-in provider only proves who a person is. The
// first time a Clerk user signs in, they are linked to the Egre user with
// the same verified email, or to a new one. Every later sign-in finds the
// link. The tables only grow (packages/db/migrations/0004_users.sql).
import { Email, Ids, UserId } from "@egre/domain"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { SqlClient } from "effect/sql"

// A person as the sign-in provider vouches for them: a verified email and
// a name to show.
export interface Profile {
  readonly email: Email
  readonly name: string
}

export class User extends Schema.Class<User>("User")({
  id: UserId,
  email: Email,
  name: Schema.String,
}) {}

const decodeUsers = Schema.decodeUnknownEffect(Schema.Array(User))
const decodeLinks = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ userId: UserId })))

export class Users extends Context.Service<Users, {
  // The Egre user a provider's user (its subject) is linked to, if any.
  readonly linkedTo: (subject: string) => Effect.Effect<Option.Option<UserId>>
  // Links a provider's user to the Egre user with this email, made if
  // there is none. Running it again, or at the same time, gives the same
  // user.
  readonly link: (subject: string, profile: Profile) => Effect.Effect<UserId>
  readonly find: (userId: UserId) => Effect.Effect<Option.Option<User>>
  // The user with this email, in any case, if they have signed in with the
  // sign-in provider, which verified it (D81). A user Better Auth made who
  // has not signed in since has an email no one verified (D79): none.
  readonly verified: (email: Email) => Effect.Effect<Option.Option<UserId>>
}>()("egre/api/Users") {
  static readonly layer = Layer.effect(
    Users,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const ids = yield* Ids

      const linkedTo = Effect.fn("Users.linkedTo")(function* (subject: string) {
        const rows = yield* sql`SELECT user_id FROM clerk_users WHERE clerk_user_id = ${subject}`
        const links = yield* decodeLinks(rows)
        return Option.map(Option.fromUndefinedOr(links[0]), (link) => link.userId)
      }, Effect.orDie)

      const byEmail = (email: Email) =>
        sql`SELECT id, email, name FROM users WHERE lower(email) = lower(${email})`.pipe(
          Effect.flatMap(decodeUsers),
          Effect.map((users) => Option.fromUndefinedOr(users[0])),
        )

      // The profile is read once, at the first sign-in; a later change of
      // email in Clerk is not followed (TD46).
      // Each statement converges: a concurrent first sign-in waits on the
      // other's insert and then does nothing, and both read the same rows.
      const link = Effect.fn("Users.link")(function* (subject: string, profile: Profile) {
        const id = yield* ids.next
        yield* sql`
          INSERT INTO users ${sql.insert({ id, email: profile.email, name: profile.name })}
          ON CONFLICT DO NOTHING`
        const user = yield* byEmail(profile.email)
        if (Option.isNone(user)) return yield* Effect.die(new Error("the user just inserted is missing"))
        yield* sql`
          INSERT INTO clerk_users ${sql.insert({ clerkUserId: subject, userId: user.value.id })}
          ON CONFLICT DO NOTHING`
        const linked = yield* linkedTo(subject)
        if (Option.isNone(linked)) return yield* Effect.die(new Error("the link just inserted is missing"))
        return linked.value
      }, Effect.orDie)

      const find = Effect.fn("Users.find")(function* (userId: UserId) {
        const rows = yield* sql`SELECT id, email, name FROM users WHERE id = ${userId}`
        return Option.fromUndefinedOr((yield* decodeUsers(rows))[0])
      }, Effect.orDie)

      const verified = Effect.fn("Users.verified")(function* (email: Email) {
        const rows = yield* sql`
          SELECT u.id AS user_id FROM users u
          WHERE lower(u.email) = lower(${email})
            AND EXISTS (SELECT 1 FROM clerk_users c WHERE c.user_id = u.id)`
        return Option.map(Option.fromUndefinedOr((yield* decodeLinks(rows))[0]), (row) => row.userId)
      }, Effect.orDie)

      return Users.of({ linkedTo, link, find, verified })
    }),
  )
}
