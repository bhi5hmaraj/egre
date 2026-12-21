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
  ModuleId,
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

// What turning modules on returned, by module id: each module's `enable`
// command's result, encoded with that command's own success schema, or null
// for a module with nothing to set up (D76). The app knows its modules and
// gives these a type at its edge.
export const EnabledModules = Schema.Record(Schema.String, Schema.Unknown)

export const CoreCatalog = {
  // Creates an event or a group in a new org. The caller becomes its owner
  // and a member with the given handle, linked to their account. It turns on
  // the modules named, or the app's defaults when none are named, each
  // through its own command in the same transaction (D76).
  "space.create": {
    effects: ["admin"],
    input: Schema.Struct({
      kind: SpaceKind,
      slug: Slug,
      name: Schema.NonEmptyString,
      handle: Handle,
      displayName: Schema.NonEmptyString,
      modules: Schema.optional(Schema.Array(ModuleId)),
    }),
    success: Schema.Struct({ space: Space, member: Member, modules: EnabledModules }),
  },
  // Turns a module on in a space later (D76).
  "module.enable": {
    effects: ["admin"],
    input: Schema.Struct({ ...OnSpace, module: ModuleId }),
    success: EnabledModules,
  },
  // Adds a person to a space before they have an account (D47), with their
  // email if known. The person with that verified email is linked at once,
  // or when they first sign in (D81).
  "member.add": {
    effects: ["draft"],
    input: Schema.Struct({ ...OnSpace, handle: Handle, displayName: Schema.NonEmptyString, email: Schema.NullOr(Email) }),
    success: Member,
  },
  // Sets or clears the email of a member who has not joined (D81). A
  // member who has joined keeps theirs.
  "member.update": {
    effects: ["draft"],
    input: Schema.Struct({ ...OnSpace, memberId: MemberId, email: Schema.NullOr(Email) }),
    success: Member,
  },
  // Links the signed-in user to a member whose email they proved at sign-in
  // (D81). The app runs it for them when they sign in; it has no route.
  "member.link": {
    effects: ["admin"],
    input: Schema.Struct({ ...OnSpace, memberId: MemberId }),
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
  // Gives a member who has joined exactly one of owner, admin and
  // participant in their space, in one command (D82).
  "role.set": {
    effects: ["admin"],
    input: Schema.Struct({ ...OnSpace, memberId: MemberId, role: Role }),
    success: Schema.Void,
  },
  // The users who hold a role in a space by a tuple of their own, with those
  // roles (D82). A member's participant role, which names the member, is not
  // in it.
  "role.list": {
    effects: ["read"],
    input: Schema.Struct(OnSpace),
    success: Schema.Array(Schema.Struct({ userId: UserId, roles: Schema.Array(Role) })),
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
