// Small helpers the command bodies share.
import { AccountingCatalog, type AccountingCommandName } from "../catalog.ts"

// The decoded input of a command in the catalog.
export type In<N extends AccountingCommandName> = (typeof AccountingCatalog)[N]["input"]["Type"]

// The catalog's shape of a command, to spread into defineAccountingCommand:
// one declaration of each schema for dispatch, HTTP, MCP and the model (D70).
export const shapeOf = <N extends AccountingCommandName>(name: N) => ({ name, ...AccountingCatalog[name] })
