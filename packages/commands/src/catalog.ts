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
  LedgerId,
  Member,
  MemberId,
  Role,
  Slug,
  UserId,
} from "@egre/domain"
import { Schema } from "effect"
import { EventLedger } from "./bridge.ts"

// The input field of a command on one ledger.
export const OnLedger = { ledgerId: LedgerId }

// How many rows a list returns at most: a positive whole number.
export const Limit = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(1)))

export const CoreCatalog = {
  // Creates an event in a new org: its space and, through the S4 bridge, its
  // ledger. The caller becomes its owner and a member with the given handle,
  // linked to their account.
  "event.create": {
    effects: ["admin"],
    input: Schema.Struct({ slug: Slug, name: Schema.NonEmptyString, handle: Handle, displayName: Schema.NonEmptyString }),
    success: Schema.Struct({ ledger: EventLedger, member: Member }),
  },
  // Adds a person to the books before they have an account (D47).
  "member.add": {
    effects: ["draft"],
    input: Schema.Struct({ ...OnLedger, handle: Handle, displayName: Schema.NonEmptyString, email: Schema.NullOr(Email) }),
    success: Member,
  },
  "member.list": {
    effects: ["read"],
    input: Schema.Struct(OnLedger),
    success: Schema.Array(Member),
  },
  // Gives a signed-up user a role on one ledger (D46, D50).
  "role.grant": {
    effects: ["admin"],
    input: Schema.Struct({ ...OnLedger, userId: UserId, role: Role }),
    success: Schema.Void,
  },
  "role.revoke": {
    effects: ["admin"],
    input: Schema.Struct({ ...OnLedger, userId: UserId, role: Role }),
    success: Schema.Void,
  },
  // The token is returned once and stored only as a hash (D48). An
  // idempotent replay returns the invite id with the token "[redacted]".
  "invite.create": {
    effects: ["admin"],
    input: Schema.Struct({ ...OnLedger, kind: InviteKind, memberId: Schema.NullOr(MemberId), email: Schema.NullOr(Email) }),
    success: Schema.Struct({ inviteId: InviteId, token: Schema.String }),
  },
  "invite.claim": {
    effects: ["admin"],
    input: Schema.Struct({ token: Schema.NonEmptyString }),
    success: Schema.Struct({ ledgerId: LedgerId, memberId: Schema.NullOr(MemberId) }),
  },
  "invite.revoke": {
    effects: ["admin"],
    input: Schema.Struct({ ...OnLedger, inviteId: InviteId }),
    success: Schema.Void,
  },
  // The audit trail of one ledger: who did what (D40).
  "command.history": {
    effects: ["read"],
    input: Schema.Struct({ ...OnLedger, limit: Schema.optional(Limit) }),
    success: Schema.Array(CommandLogRecord),
  },
} as const

export type CoreCommandName = keyof typeof CoreCatalog
