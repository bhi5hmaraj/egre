// Who may do what, as the model reads docs/authz.md and the .fga files. Two
// tables: the relations a user has on a ledger and on an entry, and the rule
// each command follows (D7, D37, D39).
import { incomeDonations, incomeSponsorship } from "@egre/accounting"
import type { CommandName } from "@egre/api"
import type { Actor, EffectTag } from "@egre/domain"
import { type Entry, type State, userOf } from "./state.ts"

// What a user holds in one ledger. Every member is a participant through
// member:x#user, so claiming a member makes the user a participant (D47).
export interface Held {
  readonly owner: boolean
  readonly admin: boolean
  readonly participant: boolean
}

export const heldBy = (s: State, user: string, ledgerId: string): Held => {
  const granted = (role: string) => s.grants.some((g) => g.ledgerId === ledgerId && g.userId === user && g.role === role)
  return {
    owner: granted("owner"),
    admin: granted("admin"),
    participant: granted("participant") || s.members.some((m) => m.ledgerId === ledgerId && m.userId === user),
  }
}

// The ledger relations of accounting.fga (and the space actions of core.fga,
// which the ledger's space has), for an event under its default
// policy (participants see expenses, D16), outside any org role, with no
// auditors: no command makes either yet. An admin is an organizer and a
// treasurer (D46).
export const ledgerRelations = (h: Held) => {
  const owner = h.owner
  const organizer = h.admin || owner
  const treasurer = h.admin || owner
  const participant = h.participant
  const expense_viewer = participant || organizer || treasurer
  const member_detail_viewer = treasurer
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
    can_manage_members: organizer,
    can_manage_roles: owner,
    can_export_full: expense_viewer && member_detail_viewer,
  } as const
}
export type LedgerRelation = keyof ReturnType<typeof ledgerRelations>

// The ledger roles a user holds, in the order Authz.roles lists them. They go
// into the command log (D50).
const ledgerRoles = ["owner", "organizer", "treasurer", "auditor", "participant"] as const
export const rolesOf = (s: State, user: string, ledgerId: string): ReadonlyArray<string> => {
  const relations = ledgerRelations(heldBy(s, user, ledgerId))
  return ledgerRoles.filter((role) => relations[role])
}

// An entry that spends money or brings it in from outside: expense viewers see it.
const isSpending = (entry: Entry) =>
  entry.postings.some(
    (p) => p.account.startsWith("Expenses:") || p.account === incomeDonations || p.account === incomeSponsorship,
  )

// The entry relations of accounting.fga. An entry that does not exist has none.
export const entryRelations = (s: State, user: string, entry: Entry | undefined) => {
  if (entry === undefined) return { can_view: false, can_reverse: false } as const
  const ledger = ledgerRelations(heldBy(s, user, entry.ledgerId))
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

// Who may run a command: any signed-in person, or a relation on the ledger
// or on the entry the input names.
export type Who =
  | { readonly _tag: "signedIn" }
  | { readonly _tag: "ledger"; readonly relation: LedgerRelation }
  | { readonly _tag: "entry"; readonly relation: EntryRelation }

const signedIn: Who = { _tag: "signedIn" }
const onLedger = (relation: LedgerRelation): Who => ({ _tag: "ledger", relation })
const onEntry = (relation: EntryRelation): Who => ({ _tag: "entry", relation })

export interface Rule {
  readonly effects: ReadonlyArray<EffectTag>
  readonly who: Who
  // Where the log row's ledger comes from: the input, or the result of a
  // command that makes its ledger or finds it from a token. A failed run of
  // the second kind is logged without a ledger.
  readonly ledger: "input" | "result"
}

// The rule of every command. A read is not logged; reads and drafts are open
// to agents, posts and admin commands are not (D39).
export const rules: { readonly [N in CommandName]: Rule } = {
  "event.create": { effects: ["admin"], who: signedIn, ledger: "result" },
  "member.add": { effects: ["draft"], who: onLedger("can_manage_members"), ledger: "input" },
  "member.list": { effects: ["read"], who: onLedger("can_view_member_detail"), ledger: "input" },
  "role.grant": { effects: ["admin"], who: onLedger("can_manage_roles"), ledger: "input" },
  "role.revoke": { effects: ["admin"], who: onLedger("can_manage_roles"), ledger: "input" },
  "entry.record": { effects: ["post"], who: onLedger("can_record_money"), ledger: "input" },
  "entry.reverse": { effects: ["post"], who: onEntry("can_reverse"), ledger: "input" },
  "entry.list": { effects: ["read"], who: onLedger("can_export_full"), ledger: "input" },
  "balances.get": { effects: ["read"], who: onLedger("can_view_member_detail"), ledger: "input" },
  "ledger.export": { effects: ["read"], who: onLedger("can_export_full"), ledger: "input" },
  "invite.create": { effects: ["admin"], who: onLedger("can_manage_members"), ledger: "input" },
  "invite.claim": { effects: ["admin"], who: signedIn, ledger: "result" },
  "invite.revoke": { effects: ["admin"], who: onLedger("can_manage_members"), ledger: "input" },
  "command.history": { effects: ["read"], who: onLedger("can_export_full"), ledger: "input" },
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
  target: { readonly ledgerId?: string; readonly entryId?: string },
): "Forbidden" | "Unauthenticated" | undefined => {
  const rule = rules[name]
  if (actor._tag === "agent" && rule.effects.some((e) => refusedToAgents.includes(e))) return "Forbidden"
  const user = userOf(actor)
  if (user === null) return rule.who._tag === "signedIn" ? "Unauthenticated" : undefined
  switch (rule.who._tag) {
    case "signedIn":
      return undefined
    case "ledger":
      return ledgerRelations(heldBy(s, user, target.ledgerId ?? ""))[rule.who.relation] ? undefined : "Forbidden"
    case "entry": {
      const entry = s.entries.find((e) => e.id === target.entryId)
      return entryRelations(s, user, entry)[rule.who.relation] ? undefined : "Forbidden"
    }
  }
}
