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
