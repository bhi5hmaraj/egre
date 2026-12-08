// Every accounting command, by name. The type makes the registry and the
// catalog agree, as the core's does (D69).
import type { AnyCommand } from "@egre/commands"
import type { AccountingCommandName } from "../catalog.ts"
import { entryList, entryRecord, entryReverse } from "./entries.ts"
import { ledgerOpen } from "./ledgers.ts"
import { balancesGet, ledgerExport, ledgerInsights } from "./reports.ts"

export const accountingRegistry = {
  "ledger.open": ledgerOpen,
  "entry.record": entryRecord,
  "entry.reverse": entryReverse,
  "entry.list": entryList,
  "balances.get": balancesGet,
  "ledger.insights": ledgerInsights,
  "ledger.export": ledgerExport,
} as const satisfies { readonly [N in AccountingCommandName]: AnyCommand & { readonly name: N } }

export { balancesGet, entryList, entryRecord, entryReverse, ledgerExport, ledgerInsights, ledgerOpen }
