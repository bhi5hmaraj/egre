// The first commands: names, inputs and outputs (D70). Wave 2 writes the
// bodies in src/commands/, one file per area, each with defineCommand and
// these schemas. HTTP routes, MCP tools and the reference model in spec/model
// use the same names and schemas. A new command needs a model command (D64).
import {
  AccountBalance,
  CommandLogRecord,
  Email,
  Entry,
  EntryForm,
  EntryId,
  EntrySeq,
  Handle,
  InviteId,
  InviteKind,
  Ledger,
  LedgerId,
  Member,
  MemberBalance,
  MemberId,
  Paise,
  Role,
  Slug,
  UserId,
} from "@egre/domain"
import { Schema } from "effect"

const OnLedger = { ledgerId: LedgerId }

// How many rows a list returns at most: a positive whole number.
const Limit = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(1)))

// A suggested transfer that clears balances (D61).
export class Settlement extends Schema.Class<Settlement>("Settlement")({
  from: MemberId,
  to: MemberId,
  amount: Paise,
}) {}

export const Catalog = {
  // Creates an event ledger in a new org. The caller becomes its owner and a
  // member with the given handle, linked to their account.
  "event.create": {
    effects: ["admin"],
    input: Schema.Struct({ slug: Slug, name: Schema.NonEmptyString, handle: Handle, displayName: Schema.NonEmptyString }),
    success: Schema.Struct({ ledger: Ledger, member: Member }),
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
  // Posts money from a form. The ledger core builds the postings (D61).
  "entry.record": {
    effects: ["post"],
    input: Schema.Struct({ ...OnLedger, form: EntryForm }),
    success: Entry,
  },
  // Posts the negation of an entry, with a reason (D11).
  "entry.reverse": {
    effects: ["post"],
    input: Schema.Struct({ ...OnLedger, entryId: EntryId, reason: Schema.NonEmptyString }),
    success: Entry,
  },
  "entry.list": {
    effects: ["read"],
    input: Schema.Struct({ ...OnLedger, afterSeq: Schema.optional(EntrySeq), limit: Schema.optional(Limit) }),
    success: Schema.Array(Entry),
  },
  "balances.get": {
    effects: ["read"],
    input: Schema.Struct(OnLedger),
    success: Schema.Struct({
      accounts: Schema.Array(AccountBalance),
      members: Schema.Array(MemberBalance),
      settlements: Schema.Array(Settlement),
    }),
  },
  // The whole ledger as a Ledger/hledger journal.
  "ledger.export": {
    effects: ["read"],
    input: Schema.Struct(OnLedger),
    success: Schema.Struct({ journal: Schema.String }),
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

export type CommandName = keyof typeof Catalog
export const commandNames = Object.keys(Catalog) as ReadonlyArray<CommandName>
