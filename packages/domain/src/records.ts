import { Schema } from "effect"
import { CommandId, EntryId, LedgerId, MemberId, OrgId, UserId } from "./ids.ts"
import { AccountPath, CalendarDate, Email, EntrySeq, Paise, Slug } from "./values.ts"

export const LedgerKind = Schema.Literals(["event", "group"])
export type LedgerKind = typeof LedgerKind.Type
export const LedgerStatus = Schema.Literals(["open", "closed"])
export type LedgerStatus = typeof LedgerStatus.Type

export class Ledger extends Schema.Class<Ledger>("Ledger")({
  id: LedgerId,
  orgId: OrgId,
  kind: LedgerKind,
  slug: Slug,
  name: Schema.NonEmptyString,
  currency: Schema.Literal("INR"),
  status: LedgerStatus,
}) {}

// A person's place in one ledger (D47). It exists before the person signs
// up; userId is set when an invite is claimed. The handle is the last segment
// of the person's accounts, such as "asha" in "Assets:Members:asha".
export class Member extends Schema.Class<Member>("Member")({
  id: MemberId,
  ledgerId: LedgerId,
  handle: Slug,
  displayName: Schema.NonEmptyString,
  email: Schema.NullOr(Email),
  userId: Schema.NullOr(UserId),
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
