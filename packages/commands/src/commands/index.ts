// Every command, by name. The type makes the registry and the catalog agree:
// a name in the catalog without a command, a command without a name in the
// catalog, or a command under another name does not compile (D69).
import type { CommandName } from "../catalog.ts"
import type { AnyCommand } from "../contract.ts"
import { entryList, entryRecord, entryReverse } from "./entries.ts"
import { eventCreate } from "./events.ts"
import { commandHistory } from "./history.ts"
import { inviteClaim, inviteCreate, inviteRevoke } from "./invites.ts"
import { memberAdd, memberList } from "./members.ts"
import { balancesGet, ledgerExport } from "./reports.ts"
import { roleGrant, roleRevoke } from "./roles.ts"

export const registry = {
  "event.create": eventCreate,
  "member.add": memberAdd,
  "member.list": memberList,
  "role.grant": roleGrant,
  "role.revoke": roleRevoke,
  "entry.record": entryRecord,
  "entry.reverse": entryReverse,
  "entry.list": entryList,
  "balances.get": balancesGet,
  "ledger.export": ledgerExport,
  "invite.create": inviteCreate,
  "invite.claim": inviteClaim,
  "invite.revoke": inviteRevoke,
  "command.history": commandHistory,
} as const satisfies { readonly [N in CommandName]: AnyCommand & { readonly name: N } }

export { commandHistory, entryList, entryRecord, entryReverse, eventCreate, inviteClaim, inviteCreate, inviteRevoke }
export { balancesGet, ledgerExport, memberAdd, memberList, roleGrant, roleRevoke }
