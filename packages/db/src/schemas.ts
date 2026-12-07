import {
  AccountPath,
  Actor,
  CalendarDate,
  CommandId,
  Email,
  EntrySource,
  InviteId,
  LedgerId,
  MemberId,
  Paise,
  UserId,
} from "@egre/domain"
import { Schema, SchemaTransformation } from "effect"
import { Model } from "effect/schema"

// Shapes used at the database edge. Those marked "promote" are candidates for
// packages/domain.

// Postgres bigint arrives from @effect/sql-pg 4.2.1 as a JS bigint (not a
// string). Decode it to Paise with a schema, never with Number(...) by hand.
export const PaiseFromBigInt = Schema.BigInt.pipe(
  Schema.decodeTo(
    Paise,
    SchemaTransformation.transform({
      decode: (amount: bigint) => Number(amount),
      encode: (amount: number) => BigInt(amount),
    }),
  ),
)

// promote: the kinds of invite link (D48).
export const InviteKind = Schema.Literals(["member", "admin", "open"])
export type InviteKind = typeof InviteKind.Type

// promote: an invite link. The token hash never leaves the database edge: it
// is only in the select and insert variants.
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

// promote: one account's balance for one member (Assets:Members:<handle> or
// Assets:Custody:<handle>).
export class MemberBalance extends Schema.Class<MemberBalance>("MemberBalance")({
  memberId: MemberId,
  account: AccountPath,
  amount: Paise,
}) {}

export const CommandStatus = Schema.Literals(["succeeded", "failed"])
export type CommandStatus = typeof CommandStatus.Type

const EffectTag = Schema.Literals(["read", "draft", "post", "admin", "external", "spend"])

// promote: one row of the command log (D36, D40, D50, D51, D58). `input`,
// `result` and `error` are already encoded with the command's own schemas.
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

// promote: one row change written by the audit trigger (D40).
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

// promote: what a reversal needs beyond the entry it reverses (D3, D40).
export class ReversalInput extends Schema.Class<ReversalInput>("ReversalInput")({
  date: CalendarDate,
  reason: Schema.NonEmptyString,
  source: EntrySource,
  sourceRef: Schema.NullOr(Schema.String),
}) {}
