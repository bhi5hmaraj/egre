// The accounting module (D75, D76): the books of a ledger. The app composes
// it with the core.
import type { EgreModule, LedgerSpaces } from "@egre/commands"
import { Layer } from "effect"
import { Books } from "./Books.ts"
import { accountingRegistry } from "./commands/index.ts"
import { BooksReader } from "./contract.ts"
import { ledgerSpacesLayer, Ledgers } from "./Ledgers.ts"

// Ledgers, Books and its read-only view, over the core's SqlClient and Ids.
// Also the S4 bridge, LedgerSpaces, that the core's commands use until S5.
export const accountingLayer = Layer.mergeAll(BooksReader.layer, ledgerSpacesLayer).pipe(
  Layer.provideMerge(Layer.merge(Books.layer, Ledgers.layer)),
)

export const accountingModule: EgreModule<Books | BooksReader | Ledgers | LedgerSpaces> = {
  id: "accounting",
  commands: Object.values(accountingRegistry),
  migrations: new URL("../migrations/", import.meta.url),
  layer: accountingLayer,
}
