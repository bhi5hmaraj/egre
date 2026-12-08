// Every core command, by name. The type makes the registry and the catalog agree:
// a name in the catalog without a command, a command without a name in the
// catalog, or a command under another name does not compile (D69).
import type { CoreCommandName } from "../catalog.ts"
import type { AnyCommand } from "../contract.ts"
import { eventCreate } from "./events.ts"
import { commandHistory } from "./history.ts"
import { inviteClaim, inviteCreate, inviteRevoke } from "./invites.ts"
import { memberAdd, memberList } from "./members.ts"
import { roleGrant, roleRevoke } from "./roles.ts"

export const coreRegistry = {
  "event.create": eventCreate,
  "member.add": memberAdd,
  "member.list": memberList,
  "role.grant": roleGrant,
  "role.revoke": roleRevoke,
  "invite.create": inviteCreate,
  "invite.claim": inviteClaim,
  "invite.revoke": inviteRevoke,
  "command.history": commandHistory,
} as const satisfies { readonly [N in CoreCommandName]: AnyCommand & { readonly name: N } }

export { commandHistory, eventCreate, inviteClaim, inviteCreate, inviteRevoke, memberAdd, memberList, roleGrant, roleRevoke }
