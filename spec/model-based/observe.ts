// What a caller observes of a command's result, in the shape the model
// predicts. Results are encoded with the catalog's own success schema, as
// HTTP and MCP send them. Ids the system made come back as `Fresh`.
import { Catalog, type CommandName } from "@egre/api"
import { Schema } from "effect"
import { cmp, type Fresh } from "../model/model.ts"

type Json = any

// The model lists by id; the system in the order rows were made.
const byId = (list: ReadonlyArray<Json>) => [...list].sort((a, b) => cmp(a.id, b.id))

const withoutCommandId = ({ commandId: _, ...entry }: Json) => entry

const observers: { readonly [N in CommandName]: (encoded: Json) => unknown } = {
  // The new org's id is not the model's to know.
  "space.create": ({ space: { orgId: _, ...space }, member, modules }) => ({ space, member, modules }),
  "module.enable": (modules) => modules,
  "ledger.open": (ledger) => ledger,
  "member.add": (member) => member,
  "member.update": (member) => member,
  "member.link": (member) => member,
  "member.list": (members) => members,
  "role.grant": () => null,
  "role.revoke": () => null,
  "role.set": () => null,
  "role.list": (holders) => holders,
  "entry.record": withoutCommandId,
  "entry.reverse": withoutCommandId,
  "entry.list": (entries) => entries.map(withoutCommandId),
  // An account whose postings sum to zero has no balance (the ledger core
  // leaves it out). Accounts sort by name, not by the database's collation.
  "balances.get": ({ accounts, members, settlements }) => ({
    accounts: accounts.filter((b: Json) => b.amount !== 0).sort((a: Json, b: Json) => cmp(a.account, b.account)),
    members: members
      .filter((b: Json) => b.amount !== 0)
      .sort((a: Json, b: Json) => cmp(a.memberId, b.memberId) || cmp(a.account, b.account)),
    settlements,
  }),
  "ledger.insights": (insights) => insights,
  "ledger.export": (journal) => journal,
  "invite.create": (invite) => invite,
  "invite.claim": (claim) => claim,
  "invite.revoke": () => null,
  "import.create": (made) => made,
  "import.list": (imports) => byId(imports),
  "import.finish": (finished) => finished,
  "draft.list": (drafts) => byId(drafts),
  "draft.edit": (draft) => draft,
  "draft.accept": ({ draft, entry }) => ({ draft, entry: withoutCommandId(entry) }),
  "draft.discard": (draft) => draft,
  "command.history": (rows) =>
    rows.map((row: Json) => ({
      name: row.name,
      module: row.module,
      spaceId: row.spaceId,
      actor: row.actor,
      roles: row.roles,
      status: row.status,
      error: row.error?._tag ?? null,
      selfApproved: row.selfApproved,
      nested: row.parentId !== null,
    })),
}

export const observe = (name: CommandName, value: unknown): unknown => {
  const encoded = Schema.encodeUnknownSync(Catalog[name].success as Schema.Codec<unknown, unknown>)(value)
  return observers[name](encoded ?? null)
}

// The ids and tokens a successful command made.
export const freshOf = (name: CommandName, value: unknown): Fresh => {
  const v = value as Json
  switch (name) {
    case "space.create":
      return {
        spaceId: v.space.id,
        memberId: v.member.id,
        ...(v.modules.accounting === undefined ? {} : { ledgerId: v.modules.accounting.id }),
      }
    case "module.enable":
      return v.accounting === undefined ? {} : { ledgerId: v.accounting.id }
    case "ledger.open":
      return { ledgerId: v.id }
    case "member.add":
      return { memberId: v.id }
    case "entry.record":
    case "entry.reverse":
      return { entryId: v.id }
    case "invite.create":
      return { inviteId: v.inviteId, token: v.token }
    case "import.create":
      return { importId: v.id }
    case "import.finish":
      return { draftIds: v.drafts.map((d: Json) => d.id) }
    case "draft.accept":
      return { entryId: v.entry.id }
    default:
      return {}
  }
}
