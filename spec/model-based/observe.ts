// What a caller observes of a command's result, in the shape the model
// predicts. Results are encoded with the catalog's own success schema, as
// HTTP and MCP send them. Ids the system made come back as `Fresh`.
import { Catalog, type CommandName } from "@egre/api"
import { Schema } from "effect"
import { cmp, type Fresh } from "../model/model.ts"

type Json = any

const withoutCommandId = ({ commandId: _, ...entry }: Json) => entry

const observers: { readonly [N in CommandName]: (encoded: Json) => unknown } = {
  "event.create": ({ ledger, member }) => ({
    ledger: {
      id: ledger.id,
      slug: ledger.slug,
      name: ledger.name,
      kind: ledger.kind,
      currency: ledger.currency,
      status: ledger.status,
    },
    member,
  }),
  "member.add": (member) => member,
  "member.list": (members) => members,
  "role.grant": () => null,
  "role.revoke": () => null,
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
  "ledger.export": (journal) => journal,
  "invite.create": (invite) => invite,
  "invite.claim": (claim) => claim,
  "invite.revoke": () => null,
  "command.history": (rows) =>
    rows.map((row: Json) => ({
      name: row.name,
      ledgerId: row.ledgerId,
      actor: row.actor,
      roles: row.roles,
      status: row.status,
      error: row.error?._tag ?? null,
      selfApproved: row.selfApproved,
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
    case "event.create":
      return { ledgerId: v.ledger.id, spaceId: v.member.spaceId, memberId: v.member.id }
    case "member.add":
      return { memberId: v.id }
    case "entry.record":
    case "entry.reverse":
      return { entryId: v.id }
    case "invite.create":
      return { inviteId: v.inviteId, token: v.token }
    default:
      return {}
  }
}
