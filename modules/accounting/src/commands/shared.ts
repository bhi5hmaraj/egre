// Small helpers the command bodies share.
import type { LedgerId, SpaceId } from "@egre/domain"
import { Effect } from "effect"
import { Ledgers } from "../Ledgers.ts"
import { AccountingCatalog, type AccountingCommandName } from "../catalog.ts"

// The decoded input of a command in the catalog.
export type In<N extends AccountingCommandName> = (typeof AccountingCatalog)[N]["input"]["Type"]

// The catalog's shape of a command, to spread into defineAccountingCommand:
// one declaration of each schema for dispatch, HTTP, MCP and the model (D70).
export const shapeOf = <N extends AccountingCommandName>(name: N) => ({ name, ...AccountingCatalog[name] })

// The space of a ledger, for the command log (D40, D50). None when there is
// no such ledger.
export const ledgerSpace = (ledgerId: LedgerId) =>
  Effect.gen(function* () {
    const ledgers = yield* Ledgers
    return yield* ledgers.get(ledgerId).pipe(
      Effect.map((ledger): SpaceId | null => ledger.spaceId),
      Effect.orElseSucceed(() => null),
    )
  })

// scopeOf for a command on one ledger.
export const onLedger = (input: { readonly ledgerId: LedgerId }) => ledgerSpace(input.ledgerId)
