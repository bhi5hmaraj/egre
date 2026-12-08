import { Schema } from "effect"
import { Model } from "effect/schema"
import { Actor, EffectTag } from "./actors.ts"
import { CommandId, InviteId, LedgerId, MemberId, OrgId, SpaceId, UserId } from "./ids.ts"
import { Email, Handle, Slug } from "./values.ts"

// A space owns people, roles and invites; modules hang their records on it
// (D74, D75). Screens call it an event or a group.
export const SpaceKind = Schema.Literals(["event", "group"])
export type SpaceKind = typeof SpaceKind.Type
export const SpaceStatus = Schema.Literals(["open", "closed"])
export type SpaceStatus = typeof SpaceStatus.Type
export class Space extends Schema.Class<Space>("Space")({
  id: SpaceId,
  orgId: OrgId,
  kind: SpaceKind,
  slug: Slug,
  name: Schema.NonEmptyString,
  status: SpaceStatus,
}) {}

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
