import { Layer } from "effect"
import { CommandLog } from "./CommandLog.ts"
import { Db } from "./Db.ts"
import { Invites } from "./Invites.ts"
import { Ledgers } from "./Ledgers.ts"
import { Members } from "./Members.ts"

// Every database service of the core, given a PgClient (as egre_app) and
// Ids. A module brings its own in its layer (D76).
export const dbServicesLayer = Layer.mergeAll(
  Db.layer,
  CommandLog.layer,
  Invites.layer,
  Ledgers.layer,
  Members.layer,
)
