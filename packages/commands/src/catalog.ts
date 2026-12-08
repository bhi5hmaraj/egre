// The core's commands: names, inputs and outputs (D70). The bodies are in
// src/commands/, one file per area, each with defineCommand and these
// schemas. A module has a catalog of its own, and the app composes them
// (D76). HTTP routes, MCP tools and the reference model in spec/model use the
// same names and schemas. A new command needs a model command (D64).
import {
  CommandLogRecord,
  Email,
  Handle,
  InviteId,
  InviteKind,
  Member,
  MemberId,
  Role,
  Slug,
  Space,
  SpaceId,
  SpaceKind,
  UserId,
} from "@egre/domain"
import { Schema } from "effect"

// The input field of a command in one space.
export const OnSpace = { spaceId: SpaceId }

// How many rows a list returns at most: a positive whole number.
export const Limit = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(1)))

export const CoreCatalog = {
  // Creates an event or a group in a new org. The caller becomes its owner
  // and a member with the given handle, linked to their account. Modules are
  // turned on by their own commands, such as accounting's ledger.open.
  "space.create": {
    effects: ["admin"],
    input: Schema.Struct({
      kind: SpaceKind,
      slug: Slug,
      name: Schema.NonEmptyString,
      handle: Handle,
      displayName: Schema.NonEmptyString,
    }),
    success: Schema.Struct({ space: Space, member: Member }),
  },
  // Adds a person to a space before they have an account (D47).
  "member.add": {
    effects: ["draft"],
    input: Schema.Struct({ ...OnSpace, handle: Handle, displayName: Schema.NonEmptyString, email: Schema.NullOr(Email) }),
    success: Member,
  },
  "member.list": {
    effects: ["read"],
    input: Schema.Struct(OnSpace),
    success: Schema.Array(Member),
  },
  // Gives a signed-up user a role in one space (D46, D50).
  "role.grant": {
    effects: ["admin"],
    input: Schema.Struct({ ...OnSpace, userId: UserId, role: Role }),
    success: Schema.Void,
  },
  "role.revoke": {
    effects: ["admin"],
    input: Schema.Struct({ ...OnSpace, userId: UserId, role: Role }),
    success: Schema.Void,
  },
  // The token is returned once and stored only as a hash (D48). An
  // idempotent replay returns the invite id with the token "[redacted]".
  "invite.create": {
    effects: ["admin"],
    input: Schema.Struct({ ...OnSpace, kind: InviteKind, memberId: Schema.NullOr(MemberId), email: Schema.NullOr(Email) }),
    success: Schema.Struct({ inviteId: InviteId, token: Schema.String }),
  },
  "invite.claim": {
    effects: ["admin"],
    input: Schema.Struct({ token: Schema.NonEmptyString }),
    success: Schema.Struct({ spaceId: SpaceId, memberId: Schema.NullOr(MemberId) }),
  },
  "invite.revoke": {
    effects: ["admin"],
    input: Schema.Struct({ ...OnSpace, inviteId: InviteId }),
    success: Schema.Void,
  },
  // The audit trail of one space, every module's commands included: who did
  // what (D40).
  "command.history": {
    effects: ["read"],
    input: Schema.Struct({ ...OnSpace, limit: Schema.optional(Limit) }),
    success: Schema.Array(CommandLogRecord),
  },
} as const

export type CoreCommandName = keyof typeof CoreCatalog
