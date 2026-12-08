import { Schema } from "effect"
import { Model } from "effect/schema"
import { Actor, EffectTag } from "./actors.ts"
import { CommandId, EntryId, InviteId, LedgerId, MemberId, OrgId, UserId } from "./ids.ts"
import { AccountPath, CalendarDate, Email, EntrySeq, Handle, Paise, Slug } from "./values.ts"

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
  handle: Handle,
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

// The kinds of invite link (D48).
export const InviteKind = Schema.Literals(["member", "admin", "open"])
export type InviteKind = typeof InviteKind.Type

// An invite link. The token hash never leaves the database edge: it is only
// in the select and insert variants.
export class Invite extends Model.Class<Invite>("Invite")({
  id: InviteId,
  ledgerId: LedgerId,
  kind: InviteKind,
  memberId: Schema.NullOr(MemberId),
  email: Schema.NullOr(Email),
  tokenHash: Model.FieldOnly(["select", "insert"])(Schema.Uint8Array),
  expiresAt: Schema.Date,
  revokedAt: Schema.NullOr(Schema.Date),
  claimedAt: Schema.NullOr(Schema.Date),
  claimedBy: Schema.NullOr(UserId),
  claimedMemberId: Schema.NullOr(MemberId),
}) {}

export const CommandStatus = Schema.Literals(["succeeded", "failed"])
export type CommandStatus = typeof CommandStatus.Type

// One row of the command log (D36, D40, D50, D51, D58). `input`, `result`
// and `error` are already encoded with the command's own schemas.
export class CommandLogRecord extends Schema.Class<CommandLogRecord>("CommandLogRecord")({
  id: CommandId,
  name: Schema.NonEmptyString,
  ledgerId: Schema.NullOr(LedgerId),
  actor: Actor,
  roles: Schema.Array(Schema.String),
  input: Schema.Unknown,
  effects: Schema.Array(EffectTag),
  status: CommandStatus,
  result: Schema.NullOr(Schema.Unknown),
  error: Schema.NullOr(Schema.Unknown),
  selfApproved: Schema.Boolean,
  requestId: Schema.NullOr(Schema.String),
  idempotencyKey: Schema.NullOr(Schema.String),
  traceId: Schema.NullOr(Schema.String),
  startedAt: Schema.Date,
  finishedAt: Schema.Date,
}) {}

export const RowChangeOp = Schema.Literals(["INSERT", "UPDATE", "DELETE"])
export type RowChangeOp = typeof RowChangeOp.Type

// One row change written by the audit trigger (D40).
export class RowChange extends Schema.Class<RowChange>("RowChange")({
  id: Schema.BigInt,
  tableName: Schema.String,
  rowId: Schema.String,
  ledgerId: Schema.NullOr(LedgerId),
  op: RowChangeOp,
  oldRow: Schema.NullOr(Schema.Unknown),
  newRow: Schema.NullOr(Schema.Unknown),
  commandId: Schema.NullOr(CommandId),
  txid: Schema.BigInt,
  dbUser: Schema.String,
  at: Schema.Date,
}) {}
