// The app's catalog: the core's commands plus each module's (D76). The
// Dispatcher composes the commands themselves from `modules`, and dies at
// startup on a name two of them share; the schemas below are the same
// composition for the routes, the MCP tools and the model.
import { AccountingCatalog, accountingModule } from "@egre/accounting"
import { CoreCatalog, type EgreModule } from "@egre/commands"

export const modules: ReadonlyArray<EgreModule> = [accountingModule]

// The modules a new space turns on when its creator names none (D76): an
// event gets its books in one call.
export const defaultModules: ReadonlyArray<string> = [accountingModule.id]

export const Catalog = { ...CoreCatalog, ...AccountingCatalog } as const

// Fails to compile when a module's catalog names a core command.
const disjoint: [Extract<keyof typeof CoreCatalog, keyof typeof AccountingCatalog>] extends [never] ? true : never = true
void disjoint

export type CommandName = keyof typeof Catalog
export const commandNames = Object.keys(Catalog) as ReadonlyArray<CommandName>
