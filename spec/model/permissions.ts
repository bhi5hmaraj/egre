// Who may do what, as the model reads docs/authz.md and the .fga files. The
// relations a user has on a space, on a ledger and on an entry, and the rule
// each command follows (D7, D37, D39).
import { incomeDonations, incomeSponsorship } from "@egre/accounting"
import type { CommandName } from "@egre/api"
import type { Actor, EffectTag } from "@egre/domain"
import { type Entry, ledgerOf, type State, userOf } from "./state.ts"

// What a user holds in one space. Every member is a participant through
// member:x#user, so claiming a member makes the user a participant (D47).
export interface Held {
  readonly owner: boolean
  readonly admin: boolean
  readonly participant: boolean
}

export const heldBy = (s: State, user: string, spaceId: string): Held => {
  const granted = (role: string) => s.grants.some((g) => g.spaceId === spaceId && g.userId === user && g.role === role)
  return {
    owner: granted("owner"),
    admin: granted("admin"),
    participant: granted("participant") || s.members.some((m) => m.spaceId === spaceId && m.userId === user),
  }
}

// The space relations of core.fga, outside any org role. An owner is an
// admin, and an admin an organizer (D46). An event's members and history are
// for its organizers; a group's participants see them too.
export const spaceRelations = (s: State, user: string, spaceId: string) => {
  const h = heldBy(s, user, spaceId)
  const group = s.spaces.find((x) => x.id === spaceId)?.kind === "group"
  const owner = h.owner
  const admin = h.admin || owner
  const organizer = admin
  const participant = h.participant
  const member_viewer = (group && participant) || organizer
  return {
    owner,
    admin,
    organizer,
    participant,
    can_manage_members: organizer,
    can_manage_roles: owner,
    can_manage_modules: owner,
    can_view_members: member_viewer,
    can_view_history: member_viewer,
  } as const
}
export type SpaceRelation = keyof ReturnType<typeof spaceRelations>

// The ledger relations of accounting.fga, outside any org role and with no
// auditors: no command makes either yet. The ledger reads its people's roles
// from its space, and the space's admins are its treasurers. ledger.open
// sets the policy of the space's kind: an event's participants see the
// expenses (D16), a group's see the member detail too (D15). A ledger that
// does not exist has no relations.
export const ledgerRelations = (s: State, user: string, ledgerId: string) => {
  const ledger = s.ledgers.find((l) => l.id === ledgerId)
  const space = spaceRelations(s, user, ledger?.spaceId ?? "")
  const group = s.spaces.find((x) => x.id === ledger?.spaceId)?.kind === "group"
  const exists = ledger !== undefined
  const owner = exists && space.owner
  const organizer = exists && space.organizer
  const treasurer = exists && space.admin
  const participant = exists && space.participant
  const expense_viewer = participant || organizer || treasurer
  const member_detail_viewer = treasurer || (group && participant)
  return {
    owner,
    organizer,
    treasurer,
    auditor: false,
    participant,
    expense_viewer,
    member_detail_viewer,
    can_view_summary: expense_viewer,
    can_view_expenses: expense_viewer,
    can_view_member_detail: member_detail_viewer,
    can_submit_expense: participant || organizer || treasurer,
    can_approve_expense: organizer || treasurer,
    can_record_money: treasurer,
    can_import_statement: organizer || treasurer,
    can_export_full: expense_viewer && member_detail_viewer,
  } as const
}
export type LedgerRelation = keyof ReturnType<typeof ledgerRelations>

// The roles a user holds in a space, in the order Authz.roles lists them with
// accounting on. Treasurer and auditor are the space's ledger's, so a space
// without one has neither. They go into the command log (D50).
export const rolesOf = (s: State, user: string, spaceId: string): ReadonlyArray<string> => {
  const space = spaceRelations(s, user, spaceId)
  const ledgerId = ledgerOf(s, spaceId)
  const ledger = ledgerId === undefined ? undefined : ledgerRelations(s, user, ledgerId)
  const held = {
    owner: space.owner,
    organizer: space.organizer,
    treasurer: ledger?.treasurer ?? false,
    auditor: ledger?.auditor ?? false,
    participant: space.participant,
  }
  return (["owner", "organizer", "treasurer", "auditor", "participant"] as const).filter((role) => held[role])
}

// An entry that spends money or brings it in from outside: expense viewers see it.
const isSpending = (entry: Entry) =>
  entry.postings.some(
    (p) => p.account.startsWith("Expenses:") || p.account === incomeDonations || p.account === incomeSponsorship,
  )

// The entry relations of accounting.fga. An entry that does not exist has none.
export const entryRelations = (s: State, user: string, entry: Entry | undefined) => {
  if (entry === undefined) return { can_view: false, can_reverse: false } as const
  const ledger = ledgerRelations(s, user, entry.ledgerId)
  const party = entry.postings.some(
    (p) => p.memberId !== null && s.members.some((m) => m.id === p.memberId && m.userId === user),
  )
  return {
    can_view: party || entry.submitter === user || (isSpending(entry) && ledger.expense_viewer) ||
      ledger.member_detail_viewer,
    can_reverse: ledger.can_approve_expense,
  } as const
}
export type EntryRelation = keyof ReturnType<typeof entryRelations>

// Who may run a command: any signed-in person, or a relation on the space,
// the ledger or the entry the input names.
export type Who =
  | { readonly _tag: "signedIn" }
  | { readonly _tag: "space"; readonly relation: SpaceRelation }
  | { readonly _tag: "ledger"; readonly relation: LedgerRelation }
  | { readonly _tag: "entry"; readonly relation: EntryRelation }

const signedIn: Who = { _tag: "signedIn" }
const onSpace = (relation: SpaceRelation): Who => ({ _tag: "space", relation })
const onLedger = (relation: LedgerRelation): Who => ({ _tag: "ledger", relation })
const onEntry = (relation: EntryRelation): Who => ({ _tag: "entry", relation })

export interface Rule {
  readonly effects: ReadonlyArray<EffectTag>
  readonly who: Who
  // The module that owns the command; null for the core's (D76).
  readonly module: string | null
  // Where the log row's space comes from: the input (its space, or its
  // ledger's), or the result of a command that makes its space or finds it
  // from a token. A failed run of the second kind is logged without a space.
  readonly space: "input" | "result"
}

const core = (effects: ReadonlyArray<EffectTag>, who: Who, space: Rule["space"] = "input"): Rule => ({
  effects,
  who,
  module: null,
  space,
})
const accounting = (effects: ReadonlyArray<EffectTag>, who: Who): Rule => ({
  effects,
  who,
  module: "accounting",
  space: "input",
})

// The rule of every command. A read is not logged; reads and drafts are open
// to agents, posts and admin commands are not (D39).
export const rules: { readonly [N in CommandName]: Rule } = {
  "space.create": core(["admin"], signedIn, "result"),
  "module.enable": core(["admin"], onSpace("can_manage_modules")),
  "member.add": core(["draft"], onSpace("can_manage_members")),
  "member.update": core(["draft"], onSpace("can_manage_members")),
  "member.link": core(["admin"], signedIn),
  "member.list": core(["read"], onSpace("can_view_members")),
  "role.grant": core(["admin"], onSpace("can_manage_roles")),
  "role.revoke": core(["admin"], onSpace("can_manage_roles")),
  "role.set": core(["admin"], onSpace("can_manage_roles")),
  "role.list": core(["read"], onSpace("can_view_members")),
  "invite.create": core(["admin"], onSpace("can_manage_members")),
  "invite.claim": core(["admin"], signedIn, "result"),
  "invite.revoke": core(["admin"], onSpace("can_manage_members")),
  "command.history": core(["read"], onSpace("can_view_history")),
  "ledger.open": accounting(["admin"], onSpace("can_manage_modules")),
  "entry.record": accounting(["post"], onLedger("can_record_money")),
  "entry.reverse": accounting(["post"], onEntry("can_reverse")),
  "entry.list": accounting(["read"], onLedger("can_export_full")),
  "balances.get": accounting(["read"], onLedger("can_view_member_detail")),
  "ledger.insights": accounting(["read"], onLedger("can_view_member_detail")),
  "ledger.export": accounting(["read"], onLedger("can_export_full")),
  "import.create": accounting(["draft"], onLedger("can_import_statement")),
  "import.list": accounting(["read"], onLedger("can_import_statement")),
  "import.finish": accounting(["draft"], onLedger("can_import_statement")),
  "draft.list": accounting(["read"], onLedger("can_approve_expense")),
  "draft.edit": accounting(["draft"], onLedger("can_approve_expense")),
  "draft.accept": accounting(["post"], onLedger("can_approve_expense")),
  "draft.discard": accounting(["draft"], onLedger("can_approve_expense")),
}

const refusedToAgents: ReadonlyArray<EffectTag> = ["post", "admin"]

export const isWrite = (name: CommandName) => rules[name].effects.some((e) => e !== "read")

// Why the actor may not run the command, or undefined if they may. A system
// job is trusted with every check, but a command for a signed-in person
// needs a person.
export const refusal = (
  s: State,
  name: CommandName,
  actor: Actor,
  target: { readonly spaceId?: string; readonly ledgerId?: string; readonly entryId?: string },
): "Forbidden" | "Unauthenticated" | undefined => {
  const rule = rules[name]
  if (actor._tag === "agent" && rule.effects.some((e) => refusedToAgents.includes(e))) return "Forbidden"
  const user = userOf(actor)
  if (user === null) return rule.who._tag === "signedIn" ? "Unauthenticated" : undefined
  switch (rule.who._tag) {
    case "signedIn":
      return undefined
    case "space":
      return spaceRelations(s, user, target.spaceId ?? "")[rule.who.relation] ? undefined : "Forbidden"
    case "ledger":
      return ledgerRelations(s, user, target.ledgerId ?? "")[rule.who.relation] ? undefined : "Forbidden"
    case "entry": {
      const entry = s.entries.find((e) => e.id === target.entryId)
      return entryRelations(s, user, entry)[rule.who.relation] ? undefined : "Forbidden"
    }
  }
}
