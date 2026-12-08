// Objects, subjects and relationship tuples, typed after the model files.
//
// The builders in `Tuples` are pure: they return the tuples for one change in
// Egre, such as granting a role or adding a member. The service writes them,
// and the outbox (D31) can store them as they are, since `TupleKey` is a
// schema. A module builds the tuples of its own types the same way, with
// `tuple` and `Grantee` (D76).
import { type LedgerId, type MemberId, type OrgId, type Role, SpaceId, type UserId } from "@egre/domain"
import { DateTime, Schema } from "effect"
import type { HeldRole, LedgerRole, OrgRole, RelationTable, Relations, SpaceRole } from "./model.ts"

// The relations an object has, carried in its type only. No value has it.
declare const relations: unique symbol

// An object in the model, such as ledger:<id>, typed with the relations its
// type has, so that a check or a tuple can only name one of them.
export interface FgaObject<T extends string = string, R extends string = string> {
  readonly type: T
  readonly id: string
  readonly [relations]?: R
}

// The relations of an object.
export type RelationsOf<O extends FgaObject> = O extends FgaObject<string, infer R> ? R : never

// The object type `T` of a relation table, such as a module's.
export type ObjectOf<Table extends RelationTable, T extends keyof Table & string> = FgaObject<T, Table[T][number]>

type CoreObject<T extends keyof typeof Relations> = ObjectOf<typeof Relations, T>

export const Obj = {
  user: (id: UserId): CoreObject<"user"> => ({ type: "user", id }),
  org: (id: OrgId): CoreObject<"org"> => ({ type: "org", id }),
  space: (id: SpaceId): CoreObject<"space"> => ({ type: "space", id }),
  member: (id: MemberId): CoreObject<"member"> => ({ type: "member", id }),
  ledger: (id: LedgerId): CoreObject<"ledger"> => ({ type: "ledger", id }),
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
  // The tuple's user: user:<id>, or member:<id>#user.
  render: (g: Grantee): string => (g._tag === "user" ? `user:${g.userId}` : `member:${g.memberId}#user`),
}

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
export const tuple = <O extends FgaObject>(
  user: string,
  relation: NoInfer<RelationsOf<O>>,
  object: O,
  condition?: TupleCondition,
): TupleKey =>
  new TupleKey(
    condition === undefined
      ? { user, relation, object: renderObject(object) }
      : { user, relation, object: renderObject(object), condition },
  )

// Where roles are held: a space, and its ledger when it keeps books (D74).
export interface RoleScope {
  readonly space: SpaceId
  readonly ledger?: LedgerId | undefined
}

// The bridge (docs/tech-debt.md TD1) until S5 of docs/plans/core-and-modules.md. The database has no
// spaces yet: a ledger stands for its event, and the event's space has the
// ledger's id. event.create links the two, and the core commands, which
// still take a ledger id, find the space here. S5 deletes both functions,
// when spaces get their own rows and the commands take a space id.
export const spaceOfLedger = (ledger: LedgerId): SpaceId => SpaceId.make(ledger)
export const scopeOfLedger = (ledger: LedgerId): RoleScope => ({ space: spaceOfLedger(ledger), ledger })

// What each app role (D46) is in the model: a role on the space, and for an
// admin also treasurer on the ledger, when there is one.
const relationsOfRole = (role: Role): { readonly space: SpaceRole; readonly ledger?: LedgerRole } => {
  switch (role) {
    case "owner":
      return { space: "owner" }
    case "admin":
      return { space: "organizer", ledger: "treasurer" }
    case "participant":
      return { space: "participant" }
  }
}

// The app roles (D46) that a set of held roles amounts to: what a screen
// shows. An owner is not listed as admin as well.
export const appRolesOf = (held: ReadonlyArray<HeldRole>): ReadonlyArray<Role> => [
  ...(held.includes("owner")
    ? ["owner" as const]
    : held.includes("organizer") && held.includes("treasurer")
    ? ["admin" as const]
    : []),
  ...(held.includes("participant") ? ["participant" as const] : []),
]

// Owners and admins must be people with accounts: the model only allows
// participant to name a member.
export type GranteeFor<R extends Role | HeldRole> = R extends "participant" ? Grantee
  : Grantee & { readonly _tag: "user" }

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

// One role on a space.
const spaceRole = <R extends SpaceRole>(space: SpaceId, role: R, grantee: GranteeFor<R>): ReadonlyArray<TupleKey> => [
  tuple(Grantee.render(grantee), role, Obj.space(space)),
]

export const Tuples = {
  // The space belongs to an org, so org roles reach into it.
  spaceInOrg: (space: SpaceId, org: OrgId): ReadonlyArray<TupleKey> => [
    tuple(`org:${org}`, "org", Obj.space(space)),
  ],

  orgRole: (org: OrgId, role: OrgRole, user: UserId): ReadonlyArray<TupleKey> => [
    tuple(`user:${user}`, role, Obj.org(org)),
  ],

  // An app role (D46). Owner and admin need a user; participant may name a
  // member who has not signed up yet.
  role: <R extends Role>(scope: RoleScope, role: R, grantee: GranteeFor<R>): ReadonlyArray<TupleKey> => {
    const relations = relationsOfRole(role)
    return [
      ...spaceRole(scope.space, relations.space, grantee),
      ...(relations.ledger === undefined || scope.ledger === undefined
        ? []
        : [tuple(Grantee.render(grantee), relations.ledger, Obj.ledger(scope.ledger))]),
    ]
  },

  spaceRole,

  // A member record belongs to its space (D47).
  member: (space: SpaceId, member: MemberId): ReadonlyArray<TupleKey> => [
    tuple(`space:${space}`, "space", Obj.member(member)),
  ],

  // Claiming an invite (D48): one tuple, and everything that names
  // member:x#user starts to apply to the user.
  claim: (member: MemberId, user: UserId): ReadonlyArray<TupleKey> => [
    tuple(`user:${user}`, "user", Obj.member(member)),
  ],

  // The ledger keeps the books of its space, and reads the space's roles.
  ledgerInSpace: (ledger: LedgerId, space: SpaceId): ReadonlyArray<TupleKey> => [
    tuple(`space:${space}`, "space", Obj.ledger(ledger)),
  ],

  // One role given on the ledger itself. Auditors with an end date use
  // `auditor`.
  ledgerRole: <R extends LedgerRole>(ledger: LedgerId, role: R, grantee: GranteeFor<R>): ReadonlyArray<TupleKey> => [
    tuple(Grantee.render(grantee), role, Obj.ledger(ledger)),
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
