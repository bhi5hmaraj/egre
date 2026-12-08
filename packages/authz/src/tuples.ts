// Objects, subjects and relationship tuples, typed after authz/model.fga.
//
// The builders in `Tuples` are pure: they return the tuples for one change in
// Egre, such as granting a role or posting an entry. The service writes them,
// and the outbox (D31) can store them as they are, since `TupleKey` is a
// schema.
import type { BankImportId, EntryId, LedgerId, MemberId, OrgId, ReceiptId, Role, UserId } from "@egre/domain"
import { DateTime, Schema } from "effect"
import type { FgaType, LedgerRole, OrgRole, RelationOf } from "./model.ts"

// The id type of each object type.
export interface IdOf {
  readonly user: UserId
  readonly org: OrgId
  readonly member: MemberId
  readonly ledger: LedgerId
  readonly entry: EntryId
  readonly receipt: ReceiptId
  readonly bank_import: BankImportId
}

// An object in the model, such as ledger:<id>.
export interface FgaObject<T extends FgaType = FgaType> {
  readonly type: T
  readonly id: IdOf[T]
}

export const Obj = {
  user: (id: UserId): FgaObject<"user"> => ({ type: "user", id }),
  org: (id: OrgId): FgaObject<"org"> => ({ type: "org", id }),
  member: (id: MemberId): FgaObject<"member"> => ({ type: "member", id }),
  ledger: (id: LedgerId): FgaObject<"ledger"> => ({ type: "ledger", id }),
  entry: (id: EntryId): FgaObject<"entry"> => ({ type: "entry", id }),
  receipt: (id: ReceiptId): FgaObject<"receipt"> => ({ type: "receipt", id }),
  bankImport: (id: BankImportId): FgaObject<"bank_import"> => ({ type: "bank_import", id }),
} as const

export const renderObject = (o: FgaObject): string => `${o.type}:${o.id}`

// Who a role or a link is given to: a user, or a member's future user (D47).
// A tuple that names member:x#user applies to whoever claims the member.
export type Grantee =
  | { readonly _tag: "user"; readonly userId: UserId }
  | { readonly _tag: "member"; readonly memberId: MemberId }
export const Grantee = {
  user: (userId: UserId): Grantee & { readonly _tag: "user" } => ({ _tag: "user", userId }),
  member: (memberId: MemberId): Grantee & { readonly _tag: "member" } => ({ _tag: "member", memberId }),
}
const renderGrantee = (g: Grantee): string => (g._tag === "user" ? `user:${g.userId}` : `member:${g.memberId}#user`)

export class TupleCondition extends Schema.Class<TupleCondition>("TupleCondition")({
  name: Schema.String,
  context: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
}) {}

// One relationship tuple, in OpenFGA's string form.
export class TupleKey extends Schema.Class<TupleKey>("TupleKey")({
  user: Schema.String,
  relation: Schema.String,
  object: Schema.String,
  condition: Schema.optionalKey(TupleCondition),
}) {}

// A tuple from parts the caller has already typed. Builders below are the
// usual way in.
export const tuple = <T extends FgaType>(
  user: string,
  relation: RelationOf<T>,
  object: FgaObject<T>,
  condition?: TupleCondition,
): TupleKey =>
  new TupleKey(
    condition === undefined
      ? { user, relation, object: renderObject(object) }
      : { user, relation, object: renderObject(object), condition },
  )

// What each app role (D46) is in the model.
export const relationsOfRole = (role: Role): ReadonlyArray<"owner" | "organizer" | "treasurer" | "participant"> => {
  switch (role) {
    case "owner":
      return ["owner"]
    case "admin":
      return ["organizer", "treasurer"]
    case "participant":
      return ["participant"]
  }
}

// The app roles (D46) that a set of ledger roles amounts to: what a screen
// shows. An owner is not listed as admin as well.
export const appRolesOf = (held: ReadonlyArray<LedgerRole>): ReadonlyArray<Role> => [
  ...(held.includes("owner")
    ? ["owner" as const]
    : held.includes("organizer") && held.includes("treasurer")
    ? ["admin" as const]
    : []),
  ...(held.includes("participant") ? ["participant" as const] : []),
]

// Owners and admins must be people with accounts: the model only allows
// participant to name a member.
export type GranteeFor<R extends Role | LedgerRole> = R extends "participant" ? Grantee : Grantee & { readonly _tag: "user" }

// Visibility switches the owner turns on by writing a tuple (docs/authz.md).
export const VisibilityGrant = Schema.Literals([
  // Totals only, without the expense lines (D16, D6).
  "participants_see_summary",
  "participants_see_expenses",
  "participants_see_member_detail",
  "organizers_see_member_detail",
  "public_summary",
])
export type VisibilityGrant = typeof VisibilityGrant.Type

export const VisibilityPolicy = {
  // Participants see expenses but not member detail (D16, D6).
  event: ["participants_see_expenses"],
  // Members of a group see each other's detail (D15).
  group: ["participants_see_expenses", "participants_see_member_detail"],
} as const satisfies Record<string, ReadonlyArray<VisibilityGrant>>

// What the tuples of a posted entry need.
export interface EntryTuples {
  readonly id: EntryId
  readonly ledgerId: LedgerId
  // Spends money or brings it in from outside, so expense viewers see it.
  readonly spending: boolean
  // The members with a posting on the entry.
  readonly parties: ReadonlyArray<MemberId>
  readonly submitter?: UserId | undefined
}

export const Tuples = {
  // The ledger belongs to an org, so org roles reach into it.
  ledgerInOrg: (ledger: LedgerId, org: OrgId): ReadonlyArray<TupleKey> => [
    tuple(`org:${org}`, "org", Obj.ledger(ledger)),
  ],

  orgRole: (org: OrgId, role: OrgRole, user: UserId): ReadonlyArray<TupleKey> => [
    tuple(`user:${user}`, role, Obj.org(org)),
  ],

  // An app role (D46). Owner and admin need a user; participant may name a
  // member who has not signed up yet.
  role: <R extends Role>(ledger: LedgerId, role: R, grantee: GranteeFor<R>): ReadonlyArray<TupleKey> =>
    relationsOfRole(role).map((relation) => tuple(renderGrantee(grantee), relation, Obj.ledger(ledger))),

  // One role from the full model, for the roles the first release has no
  // screens for. Auditors with an end date use `auditor`.
  ledgerRole: <R extends LedgerRole>(ledger: LedgerId, role: R, grantee: GranteeFor<R>): ReadonlyArray<TupleKey> => [
    tuple(renderGrantee(grantee), role, Obj.ledger(ledger)),
  ],

  // An auditor whose access ends at `expiresAt`, if given.
  auditor: (ledger: LedgerId, user: UserId, expiresAt?: DateTime.DateTime): ReadonlyArray<TupleKey> => [
    tuple(
      `user:${user}`,
      "auditor",
      Obj.ledger(ledger),
      expiresAt === undefined
        ? undefined
        : new TupleCondition({ name: "before_expiry", context: { expires_at: DateTime.formatIso(expiresAt) } }),
    ),
  ],

  // A member record belongs to its ledger (D47).
  member: (ledger: LedgerId, member: MemberId): ReadonlyArray<TupleKey> => [
    tuple(`ledger:${ledger}`, "ledger", Obj.member(member)),
  ],

  // Claiming an invite (D48): one tuple, and everything that names
  // member:x#user starts to apply to the user.
  claim: (member: MemberId, user: UserId): ReadonlyArray<TupleKey> => [
    tuple(`user:${user}`, "user", Obj.member(member)),
  ],

  // The tuples for a posted entry.
  entry: (entry: EntryTuples): ReadonlyArray<TupleKey> => {
    const object = Obj.entry(entry.id)
    const parties = [...new Set(entry.parties)]
    return [
      tuple(`ledger:${entry.ledgerId}`, "ledger", object),
      ...(entry.spending ? [tuple(`ledger:${entry.ledgerId}`, "spending_of", object)] : []),
      ...parties.map((m) => tuple(`member:${m}#user`, "party", object)),
      ...(entry.submitter === undefined ? [] : [tuple(`user:${entry.submitter}`, "submitter", object)]),
    ]
  },

  // One party on an entry.
  party: (entry: EntryId, grantee: Grantee): ReadonlyArray<TupleKey> => [
    tuple(renderGrantee(grantee), "party", Obj.entry(entry)),
  ],

  receipt: (receipt: {
    readonly id: ReceiptId
    readonly ledgerId: LedgerId
    readonly recipient: MemberId
  }): ReadonlyArray<TupleKey> => [
    tuple(`ledger:${receipt.ledgerId}`, "ledger", Obj.receipt(receipt.id)),
    tuple(`member:${receipt.recipient}#user`, "recipient", Obj.receipt(receipt.id)),
  ],

  bankImport: (bankImport: {
    readonly id: BankImportId
    readonly ledgerId: LedgerId
    readonly uploader: UserId
  }): ReadonlyArray<TupleKey> => [
    tuple(`ledger:${bankImport.ledgerId}`, "ledger", Obj.bankImport(bankImport.id)),
    tuple(`user:${bankImport.uploader}`, "uploader", Obj.bankImport(bankImport.id)),
  ],

  visibility: (ledger: LedgerId, grants: ReadonlyArray<VisibilityGrant>): ReadonlyArray<TupleKey> =>
    [...new Set(grants)].map((grant) => {
      const object = Obj.ledger(ledger)
      switch (grant) {
        case "participants_see_summary":
          return tuple(`ledger:${ledger}#participant`, "summary_viewer", object)
        case "participants_see_expenses":
          return tuple(`ledger:${ledger}#participant`, "expense_viewer", object)
        case "participants_see_member_detail":
          return tuple(`ledger:${ledger}#participant`, "member_detail_viewer", object)
        case "organizers_see_member_detail":
          return tuple(`ledger:${ledger}#organizer`, "member_detail_viewer", object)
        case "public_summary":
          return tuple("user:*", "summary_viewer", object)
      }
    }),
} as const
