import { CalendarDate, CommandId, EntryId, LedgerId, MemberId, SpaceId } from "@egre/domain"
import { Schema } from "effect"
import { AccountPath, EntrySeq, Paise } from "./values.ts"

export const LedgerStatus = Schema.Literals(["open", "closed"])
export type LedgerStatus = typeof LedgerStatus.Type

// The books of one space (D74). A closed ledger takes no entries.
export class Ledger extends Schema.Class<Ledger>("Ledger")({
  id: LedgerId,
  spaceId: SpaceId,
  currency: Schema.Literal("INR"),
  status: LedgerStatus,
}) {}

export class Posting extends Schema.Class<Posting>("Posting")({
  account: AccountPath,
  amount: Paise,
  // Set when the account belongs to a member: Assets:Members:<handle> or
  // Assets:Custody:<handle>.
  memberId: Schema.NullOr(MemberId),
}) {}

export const EntryKind = Schema.Literals([
  "spend",
  "split",
  "spend+split",
  "charge",
  "payment",
  "contribution",
  "donation",
  "reimbursement",
  "handover",
  "settlement",
  "reversal",
])
export type EntryKind = typeof EntryKind.Type

export const EntrySource = Schema.Literals(["manual", "spreadsheet", "bank_import", "close", "agent_draft"])
export type EntrySource = typeof EntrySource.Type

// An entry before it has a number: what the ledger core builds and the
// database stores.
export class NewEntry extends Schema.Class<NewEntry>("NewEntry")({
  date: CalendarDate,
  kind: EntryKind,
  payee: Schema.NonEmptyString,
  memo: Schema.String,
  postings: Schema.Array(Posting),
  reversesId: Schema.NullOr(EntryId),
  reason: Schema.NullOr(Schema.NonEmptyString),
  source: EntrySource,
  sourceRef: Schema.NullOr(Schema.String),
}) {}

export class Entry extends Schema.Class<Entry>("Entry")({
  id: EntryId,
  ledgerId: LedgerId,
  seq: EntrySeq,
  date: CalendarDate,
  kind: EntryKind,
  payee: Schema.NonEmptyString,
  memo: Schema.String,
  postings: Schema.Array(Posting),
  reversesId: Schema.NullOr(EntryId),
  reason: Schema.NullOr(Schema.NonEmptyString),
  source: EntrySource,
  sourceRef: Schema.NullOr(Schema.String),
  commandId: CommandId,
  selfApproved: Schema.Boolean,
}) {}

export class AccountBalance extends Schema.Class<AccountBalance>("AccountBalance")({
  account: AccountPath,
  amount: Paise,
}) {}

// One account's balance for one member (Assets:Members:<handle> or
// Assets:Custody:<handle>).
export class MemberBalance extends Schema.Class<MemberBalance>("MemberBalance")({
  memberId: MemberId,
  account: AccountPath,
  amount: Paise,
}) {}

// What a reversal needs beyond the entry it reverses (D3, D40).
export class ReversalInput extends Schema.Class<ReversalInput>("ReversalInput")({
  date: CalendarDate,
  reason: Schema.NonEmptyString,
  source: EntrySource,
  sourceRef: Schema.NullOr(Schema.String),
}) {}

// ---------------------------------------------------------------------------
// Insights: the numbers behind the event page's charts (docs/spec.md, Views).
// Every amount is a sum of posted postings, so a reversal and the entry it
// reverses cancel out.

// Money in from one source: an income account, negated, such as Tickets,
// Sponsorship, Contributions, Donations or CostRecovery (shares of split
// costs).
export class SourceTotal extends Schema.Class<SourceTotal>("SourceTotal")({
  source: Schema.NonEmptyString,
  amount: Paise,
}) {}

// Money spent on one category: Expenses:<category> with its subcategories.
export class CategoryTotal extends Schema.Class<CategoryTotal>("CategoryTotal")({
  category: Schema.NonEmptyString,
  amount: Paise,
}) {}

// The spending of one day, or of the week that starts on `from` (a Monday).
export class SpendingPoint extends Schema.Class<SpendingPoint>("SpendingPoint")({
  from: CalendarDate,
  amount: Paise,
}) {}

// One member's position on their member account (Assets:Members:<handle>).
// share: what they were charged against income (a ticket, their part of a
// split, a contribution); paid: share − net, so what they put in, less what
// was paid back to them; net: the balance, positive when they owe the event.
export class MemberPosition extends Schema.Class<MemberPosition>("MemberPosition")({
  memberId: MemberId,
  paid: Paise,
  share: Paise,
  net: Paise,
}) {}

export const SpendingUnit = Schema.Literals(["day", "week"])
export type SpendingUnit = typeof SpendingUnit.Type

export class Insights extends Schema.Class<Insights>("Insights")({
  // Every entry in the books, reversals included.
  entries: Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0))),
  // Largest first; sources that sum to zero are left out.
  moneyIn: Schema.Array(SourceTotal),
  // Largest first; categories that sum to zero are left out.
  spending: Schema.Array(CategoryTotal),
  // What is left: Assets:Bank:* and Assets:Custody:* (cash people hold for
  // the event).
  held: Schema.Struct({ bank: Paise, cash: Paise }),
  // The sum of every member account: positive when members owe the event
  // more than it owes them.
  owedByMembers: Paise,
  // Every other account (none yet; Equity after closing, for one). With it,
  // totals.moneyIn = totals.spent + totals.left + owedByMembers + other.
  other: Paise,
  totals: Schema.Struct({ moneyIn: Paise, spent: Paise, left: Paise }),
  // Spending by day, from the first day with spending to the last, days
  // without spending at zero; by week (from Monday) when those days are more
  // than 60 apart.
  overTime: Schema.Struct({ unit: SpendingUnit, points: Schema.Array(SpendingPoint) }),
  // Members with any posting on their member account that does not cancel
  // out, by member id.
  members: Schema.Array(MemberPosition),
}) {}
