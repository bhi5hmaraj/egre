import { Effect, Schema } from "effect"
import { Model } from "effect/schema"
import { Actor, EffectTag } from "./actors.ts"
import { CommandId, InviteId, MemberId, OrgId, SpaceId, UserId } from "./ids.ts"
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

// A person's place in one space (D47, D74). It exists before the person
// signs up; userId is set when an invite is claimed. The handle is the last
// segment of the person's accounts, such as "asha" in "Assets:Members:asha".
export class Member extends Schema.Class<Member>("Member")({
  id: MemberId,
  spaceId: SpaceId,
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
  spaceId: SpaceId,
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
// and `error` are already encoded with the command's own schemas. `module` is
// the module the command belongs to, or null for the core's (D76). `spaceId`
// is the space it ran in, when it ran in one. `parentId` is the command that
// ran this one through dispatch, in the same transaction, such as the
// space.create that turned a module on (D76); null for a command a caller ran.
export class CommandLogRecord extends Schema.Class<CommandLogRecord>("CommandLogRecord")({
  id: CommandId,
  name: Schema.NonEmptyString,
  module: Schema.NullOr(Schema.NonEmptyString),
  spaceId: Schema.NullOr(SpaceId),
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
  parentId: Schema.NullOr(CommandId).pipe(Schema.withConstructorDefault(Effect.succeed(null))),
}) {}

export const RowChangeOp = Schema.Literals(["INSERT", "UPDATE", "DELETE"])
export type RowChangeOp = typeof RowChangeOp.Type

// One row change written by the audit trigger (D40). The table is named
// <schema>.<table> for a module's table, such as accounting.drafts.
export class RowChange extends Schema.Class<RowChange>("RowChange")({
  id: Schema.BigInt,
  tableName: Schema.String,
  rowId: Schema.String,
  spaceId: Schema.NullOr(SpaceId),
  op: RowChangeOp,
  oldRow: Schema.NullOr(Schema.Unknown),
  newRow: Schema.NullOr(Schema.Unknown),
  commandId: Schema.NullOr(CommandId),
  txid: Schema.BigInt,
  dbUser: Schema.String,
  at: Schema.Date,
}) {}
