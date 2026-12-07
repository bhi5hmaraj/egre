import { Layer } from "effect"
import { Books } from "./Books.ts"
import { CommandLog } from "./CommandLog.ts"
import { Db } from "./Db.ts"
import { Invites } from "./Invites.ts"
import { Ledgers } from "./Ledgers.ts"
import { Members } from "./Members.ts"

// Every database service, given a PgClient (as egre_app) and Ids.
export const dbServicesLayer = Layer.mergeAll(
  Db.layer,
  Books.layer,
  CommandLog.layer,
  Invites.layer,
  Ledgers.layer,
  Members.layer,
)
