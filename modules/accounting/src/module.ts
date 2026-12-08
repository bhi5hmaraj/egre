// The accounting module (D75, D76): the books of a ledger. The app composes
// it with the core.
import type { EgreModule } from "@egre/commands"
import { Layer } from "effect"
import { accountingApi } from "./api.ts"
import { accountingRoles } from "./authz.ts"
import { Books } from "./Books.ts"
import { accountingRegistry } from "./commands/index.ts"
import { BooksReader } from "./contract.ts"
import { Ledgers } from "./Ledgers.ts"

// Ledgers, Books and its read-only view, over the core's SqlClient and Ids.
export const accountingLayer = BooksReader.layer.pipe(Layer.provideMerge(Layer.merge(Books.layer, Ledgers.layer)))

export const accountingModule: EgreModule<Books | BooksReader | Ledgers> = {
  id: "accounting",
  commands: Object.values(accountingRegistry),
  migrations: new URL("../migrations/", import.meta.url),
  authz: new URL("../accounting.fga", import.meta.url),
  roles: accountingRoles,
  layer: accountingLayer,
  api: accountingApi,
  // Turning accounting on in a space opens its books (D76).
  enable: "ledger.open",
}
