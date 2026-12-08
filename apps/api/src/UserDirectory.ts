// The UserDirectory the commands use (D48), read from Better Auth's user
// table. The core does not know Better Auth; this is the app's side of that
// boundary. It reads the auth schema through its own small pool, with the
// connection Better Auth uses (AuthConfig.databaseUrl), and never writes.
//
// Open: sign-up does not verify the address yet, so the email is the one the
// user typed when they signed up.
import { UserDirectory } from "@egre/commands"
import { Email, type UserId } from "@egre/domain"
import { Effect, Layer, Option, Redacted, Schema } from "effect"
import pg from "pg"
import { AuthConfig, authSchema } from "./Auth.ts"

const decodeEmail = Schema.decodeUnknownOption(Email)

export const userDirectoryLayer = Layer.effect(
  UserDirectory,
  Effect.gen(function* () {
    const config = yield* AuthConfig
    const pool = yield* Effect.acquireRelease(
      Effect.sync(
        () =>
          new pg.Pool({
            connectionString: Redacted.value(config.databaseUrl),
            options: `-c search_path=${authSchema}`,
            application_name: "egre-users",
            max: 4,
          }),
      ),
      (pool) => Effect.promise(() => pool.end()),
    )

    const emailOf = Effect.fn("UserDirectory.emailOf")(function* (userId: UserId) {
      const result = yield* Effect.tryPromise(() =>
        pool.query<{ email: string }>(`SELECT email FROM "user" WHERE id = $1`, [userId])
      ).pipe(Effect.orDie)
      const row = result.rows[0]
      // An address Egre's brand refuses is treated as none: no invite is
      // bound to it.
      return row === undefined ? Option.none<Email>() : decodeEmail(row.email)
    })

    return UserDirectory.of({ emailOf })
  }),
)
