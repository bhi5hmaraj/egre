// Users (D79): Egre keeps its own user ids. The first sign-in of a Clerk
// user links them to the Egre user with the same verified email, in any
// case, or makes one; later sign-ins find the link. Users that Better Auth
// made keep their ids, so the person with that verified email takes over
// their memberships. The commands read a user's email from here (D48).
import { assert, layer } from "@effect/vitest"
import { UserDirectory } from "@egre/commands"
import { runMigrations } from "@egre/db"
import { PgTestServer, TestDatabase, withOwnerClient } from "@egre/db/testing"
import { Email, Ids, UserId } from "@egre/domain"
import { Effect, Layer, Option } from "effect"
import { SqlClient } from "effect/sql"
import { randomUUID } from "node:crypto"
import { modules } from "../../apps/api/src/catalog.ts"
import { Auth, SignIn, TestSignIns } from "../../apps/api/src/Auth.ts"
import { PersonalTokens } from "../../apps/api/src/PersonalTokens.ts"
import { userDirectoryLayer } from "../../apps/api/src/UserDirectory.ts"
import { Users } from "../../apps/api/src/Users.ts"

const services = Layer.mergeAll(Auth.layer, userDirectoryLayer).pipe(
  Layer.provideMerge(Layer.merge(Users.layer, PersonalTokens.layer)),
  Layer.provideMerge(SignIn.layerTest),
  Layer.provide(Ids.layer),
  Layer.provideMerge(TestDatabase.layer),
)

// Signs in as a person with this verified email: their Egre user id.
const signIn = (email: string, name: string) =>
  Effect.gen(function* () {
    const token = yield* (yield* TestSignIns).issue({ email: Email.make(email), name })
    return (yield* (yield* Auth).userOf(token)).userId
  })

const count = (table: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{ n: number }>`SELECT count(*)::int AS n FROM ${sql(table)}`
    return rows[0]!.n
  })

layer(PgTestServer.layer)("users", (it) => {
  it.layer(services, { buildPerTest: true })((it) => {
    it.effect("the first sign-in makes a user; the same verified email is the same user, in any case", () =>
      Effect.gen(function* () {
        const asha = yield* signIn("asha@example.com", "Asha")
        assert.strictEqual(yield* signIn("asha@example.com", "Asha"), asha)
        assert.strictEqual(yield* signIn("Asha@Example.COM", "Asha Rao"), asha)
        const ravi = yield* signIn("ravi@example.com", "Ravi")
        assert.notStrictEqual(ravi, asha)
        assert.strictEqual(yield* count("users"), 2)

        const users = yield* Users
        const found = yield* users.find(asha)
        assert.deepStrictEqual(Option.map(found, (u) => [u.email, u.name]), Option.some(["asha@example.com", "Asha"]))
      }))

    it.effect("a second Clerk user with the same verified email is linked to the same Egre user", () =>
      Effect.gen(function* () {
        const users = yield* Users
        const profile = { email: Email.make("meera@example.com"), name: "Meera" }
        const first = yield* users.link("user_meera_1", profile)
        const second = yield* users.link("user_meera_2", { ...profile, email: Email.make("MEERA@example.com") })
        assert.strictEqual(second, first)
        assert.deepStrictEqual(yield* users.linkedTo("user_meera_2"), Option.some(first))
        assert.deepStrictEqual(yield* users.linkedTo("user_nobody"), Option.none())
      }))

    it.effect("links an existing user by email, keeping their id", () =>
      Effect.gen(function* () {
        const db = yield* TestDatabase
        yield* db.asOwner((sql) =>
          sql`INSERT INTO users (id, email, name) VALUES ('ba_kiran_7Hq', 'kiran@example.com', 'Kiran')`
        )
        assert.strictEqual(yield* signIn("kiran@example.com", "Kiran K"), UserId.make("ba_kiran_7Hq"))
      }))

    it.effect("first sign-ins at the same time make one user and one link", () =>
      Effect.gen(function* () {
        const users = yield* Users
        const profile = { email: Email.make("dev@example.com"), name: "Dev" }
        const ids = yield* Effect.forEach(
          Array.from({ length: 12 }, (_, i) => `user_dev_${i % 3}`),
          (subject) => users.link(subject, profile),
          { concurrency: "unbounded" },
        )
        assert.strictEqual(new Set(ids).size, 1)
        assert.strictEqual(yield* count("users"), 1)
        assert.strictEqual(yield* count("clerk_users"), 3)
      }))

    it.effect("the commands read a user's email from here, and none for an unknown user", () =>
      Effect.gen(function* () {
        const asha = yield* signIn("asha@example.com", "Asha")
        const directory = yield* UserDirectory
        assert.deepStrictEqual(yield* directory.emailOf(asha), Option.some(Email.make("asha@example.com")))
        assert.deepStrictEqual(yield* directory.emailOf(UserId.make("nobody")), Option.none())
      }))

    it.effect("users and links only grow: the app cannot change or delete them", () =>
      Effect.gen(function* () {
        yield* signIn("asha@example.com", "Asha")
        const sql = yield* SqlClient.SqlClient
        for (const statement of [
          sql`UPDATE users SET email = 'mallory@example.com'`,
          sql`DELETE FROM clerk_users`,
          sql`UPDATE clerk_users SET user_id = 'someone-else'`,
        ]) {
          const outcome = yield* Effect.exit(statement)
          assert.strictEqual(outcome._tag, "Failure")
        }
      }))
  })

  it.effect("the migration makes Better Auth's users Egre users with the same ids", () =>
    Effect.gen(function* () {
      const pg = yield* PgTestServer
      const name = `egre_ba_${randomUUID().replaceAll("-", "")}`
      yield* Effect.acquireRelease(
        withOwnerClient(pg, "postgres", (admin) => admin.unsafe(`CREATE DATABASE ${name}`).unprepared),
        () =>
          withOwnerClient(pg, "postgres", (admin) => admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).unprepared)
            .pipe(Effect.ignore),
      ).pipe(Effect.orDie)
      // Better Auth's user table, as it made it, with two people.
      yield* withOwnerClient(pg, name, (sql) =>
        Effect.gen(function* () {
          yield* sql.unsafe(`CREATE SCHEMA auth`).unprepared
          yield* sql.unsafe(`CREATE TABLE auth."user" (
            id text PRIMARY KEY, name text NOT NULL, email text NOT NULL UNIQUE,
            "emailVerified" boolean NOT NULL, image text,
            "createdAt" timestamptz NOT NULL, "updatedAt" timestamptz NOT NULL)`).unprepared
          yield* sql.unsafe(`INSERT INTO auth."user" VALUES
            ('ba_asha_x1', 'Asha', 'asha@example.com', false, NULL, now(), now()),
            ('ba_ravi_y2', '', 'ravi@example.com', false, NULL, now(), now())`).unprepared
        })).pipe(Effect.orDie)

      yield* withOwnerClient(pg, name, (owner) =>
        runMigrations(modules).pipe(Effect.provideService(SqlClient.SqlClient, owner))).pipe(Effect.orDie)

      const users = yield* withOwnerClient(pg, name, (sql) =>
        sql<{ id: string; email: string; name: string }>`SELECT id, email, name FROM users ORDER BY id`).pipe(
        Effect.orDie,
      )
      assert.deepStrictEqual(users.map((u) => [u.id, u.email, u.name]), [
        ["ba_asha_x1", "asha@example.com", "Asha"],
        ["ba_ravi_y2", "ravi@example.com", "ravi@example.com"],
      ])
      // Better Auth's own table is left as it was.
      const left = yield* withOwnerClient(pg, name, (sql) => sql<{ n: number }>`SELECT count(*)::int AS n FROM auth."user"`)
        .pipe(Effect.orDie)
      assert.strictEqual(left[0]!.n, 2)
    }))
})
