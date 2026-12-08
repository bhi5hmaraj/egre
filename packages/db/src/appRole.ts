// The app's role, egre_app (D41). The core's first migration creates it, with
// LOGIN and no password, and every migration grants it only what it needs.
// Its password comes from DATABASE_URL: the process sets it at startup, as
// the owner, right after the migrations, so a fresh database needs no step by
// hand. Only a SCRAM verifier is sent, never the password, so it cannot show
// in Postgres's logs.
import { Effect, Redacted } from "effect"
import { SqlClient } from "effect/sql"
import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto"

export const appRole = "egre_app"

const iterations = 4096

// The SCRAM-SHA-256 verifier Postgres stores for a password (RFC 5802,
// RFC 7677), in the form ALTER ROLE ... PASSWORD accepts as already hashed.
export const scramVerifier = (password: string, salt: Buffer = randomBytes(16)): string => {
  const salted = pbkdf2Sync(password.normalize("NFKC"), salt, iterations, 32, "sha256")
  const clientKey = createHmac("sha256", salted).update("Client Key").digest()
  const storedKey = createHash("sha256").update(clientKey).digest()
  const serverKey = createHmac("sha256", salted).update("Server Key").digest()
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${storedKey.toString("base64")}:${serverKey.toString("base64")}`
}

// Sets egre_app's password to the one in the app's URL, with the SqlClient in
// context connected as the owner. Does nothing when the URL names another
// user or no password. If the owner may not change roles, it logs a warning
// and leaves the password as it is: someone set it by hand.
export const setAppRolePassword = Effect.fn("setAppRolePassword")(function* (appUrl: Redacted.Redacted<string>) {
  const url = URL.parse(Redacted.value(appUrl))
  if (url === null || decodeURIComponent(url.username) !== appRole || url.password === "") return
  const sql = yield* SqlClient.SqlClient
  // The verifier is base64 and digits only: no quote can end the literal.
  const verifier = scramVerifier(decodeURIComponent(url.password))
  yield* sql.unsafe(`ALTER ROLE ${appRole} WITH LOGIN PASSWORD '${verifier}'`).unprepared.pipe(
    Effect.catchTag("SqlError", (error) =>
      Effect.logWarning(`Could not set the password of ${appRole}; set it by hand if sign-in to Postgres fails`, error),
    ),
  )
})
