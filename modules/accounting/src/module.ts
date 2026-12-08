// The accounting module (D75, D76): the books of a ledger. The app composes
// it with the core.
import type { EgreModule } from "@egre/commands"
import type { SpaceId } from "@egre/domain"
import { Effect, Layer, Schema } from "effect"
import { accountingApi } from "./api.ts"
import { accountingRoles } from "./authz.ts"
import { Books } from "./Books.ts"
import { accountingRegistry } from "./commands/index.ts"
import { BooksReader } from "./contract.ts"
import { Drafts } from "./Drafts.ts"
import { Imports } from "./Imports.ts"
import { Ledgers } from "./Ledgers.ts"
import { Ledger } from "./records.ts"

// Ledgers, Books and its read-only view, imports and drafts, over the core's SqlClient and Ids.
export const accountingLayer = BooksReader.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(Books.layer, Ledgers.layer, Imports.layer, Drafts.layer)),
)

// The space's books as they are now, as ledger.open returned them: a space
// that turned accounting on has them (D76), so a missing one is a bug.
const viewBooks = (spaceId: SpaceId) =>
  Ledgers.use((ledgers) => ledgers.findBySpace(spaceId)).pipe(
    Effect.flatMap(Schema.encodeEffect(Ledger)),
    Effect.provide(Ledgers.layer),
    Effect.orDie,
  )

export const accountingModule: EgreModule<Books | BooksReader | Ledgers | Imports | Drafts> = {
  id: "accounting",
  commands: Object.values(accountingRegistry),
  migrations: new URL("../migrations/", import.meta.url),
  authz: new URL("../accounting.fga", import.meta.url),
  roles: accountingRoles,
  layer: accountingLayer,
  api: accountingApi,
  // Turning accounting on in a space opens its books (D76).
  enable: "ledger.open",
  view: viewBooks,
}
