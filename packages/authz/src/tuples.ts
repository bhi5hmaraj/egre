// Objects, subjects and relationship tuples, typed after the model files.
//
// The builders in `Tuples` are pure: they return the tuples for one change in
// Egre, such as granting a role or adding a member. The service writes them,
// and the outbox (D31) can store them as they are, since `TupleKey` is a
// schema. A module builds the tuples of its own types the same way, with
// `tuple` and `Grantee` (D76).
import type { MemberId, OrgId, Role, SpaceId, SpaceKind, UserId } from "@egre/domain"
import { Schema } from "effect"
import type { OrgRole, RelationTable, Relations, SpaceRole } from "./model.ts"

// The relations an object has, carried in its type only. No value has it.
declare const relations: unique symbol

// An object in the model, such as space:<id>, typed with the relations its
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

// Owners and admins must be people with accounts: the model only allows
// participant to name a member.
export type GranteeFor<R extends SpaceRole> = R extends "participant" ? Grantee
  : Grantee & { readonly _tag: "user" }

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
  role: <R extends Role>(space: SpaceId, role: R, grantee: GranteeFor<R>): ReadonlyArray<TupleKey> =>
    spaceRole(space, role, grantee),

  // Any role on a space, such as organizer alone.
  spaceRole,

  // Who sees a new space's members (core.fga, member_viewer): in a group,
  // its participants; in an event, only its organizers, who always do.
  memberVisibility: (space: SpaceId, kind: SpaceKind): ReadonlyArray<TupleKey> =>
    kind === "group" ? [tuple(`space:${space}#participant`, "member_viewer", Obj.space(space))] : [],

  // A member record belongs to its space (D47).
  member: (space: SpaceId, member: MemberId): ReadonlyArray<TupleKey> => [
    tuple(`space:${space}`, "space", Obj.member(member)),
  ],

  // Claiming an invite (D48): one tuple, and everything that names
  // member:x#user starts to apply to the user.
  claim: (member: MemberId, user: UserId): ReadonlyArray<TupleKey> => [
    tuple(`user:${user}`, "user", Obj.member(member)),
  ],
} as const
