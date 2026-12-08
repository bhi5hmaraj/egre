// The accounting module (D75, D76): the books of a ledger. The app composes
// it with the core.
import type { EgreModule } from "@egre/commands"
import { Layer } from "effect"
import { Books } from "./Books.ts"
import { accountingRegistry } from "./commands/index.ts"
import { BooksReader } from "./contract.ts"

// Books and its read-only view, over the core's SqlClient and Ids.
export const accountingLayer = BooksReader.layer.pipe(Layer.provideMerge(Books.layer))

export const accountingModule: EgreModule<Books | BooksReader> = {
  id: "accounting",
  commands: Object.values(accountingRegistry),
  migrations: new URL("../migrations/", import.meta.url),
  layer: accountingLayer,
}
