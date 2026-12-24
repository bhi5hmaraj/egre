// Every core command, by name. The type makes the registry and the catalog agree:
// a name in the catalog without a command, a command without a name in the
// catalog, or a command under another name does not compile (D69).
import type { CoreCommandName } from "../catalog.ts"
import type { AnyCommand } from "../contract.ts"
import { spaceCreate } from "./spaces.ts"
import { commandHistory } from "./history.ts"
import { inviteClaim, inviteCreate, inviteRevoke } from "./invites.ts"
import { memberAdd, memberLink, memberList, memberUpdate } from "./members.ts"
import { moduleEnable } from "./modules.ts"
import { roleGrant, roleList, roleRevoke, roleSet } from "./roles.ts"

export const coreRegistry = {
  "space.create": spaceCreate,
  "module.enable": moduleEnable,
  "member.add": memberAdd,
  "member.update": memberUpdate,
  "member.link": memberLink,
  "member.list": memberList,
  "role.grant": roleGrant,
  "role.revoke": roleRevoke,
  "role.set": roleSet,
  "role.list": roleList,
  "invite.create": inviteCreate,
  "invite.claim": inviteClaim,
  "invite.revoke": inviteRevoke,
  "command.history": commandHistory,
} as const satisfies { readonly [N in CoreCommandName]: AnyCommand & { readonly name: N } }

export {
  commandHistory,
  inviteClaim,
  inviteCreate,
  inviteRevoke,
  memberAdd,
  memberLink,
  memberList,
  memberUpdate,
  moduleEnable,
  roleGrant,
  roleList,
  roleRevoke,
  roleSet,
  spaceCreate,
}
