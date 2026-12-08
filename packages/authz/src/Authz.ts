// The Authz service: permission checks and relationship tuples, over OpenFGA
// (D7). Every command checks its permission here (D45, invariant 5).
import { Forbidden, type LedgerId, type MemberId, type Role, type SpaceId, type UserId } from "@egre/domain"
import { Context, DateTime, Effect, Layer, Option, Schema } from "effect"
import { FetchHttpClient } from "effect/http"
import { FgaConfig } from "./FgaConfig.ts"
import {
  ConditionalRelations,
  type FgaType,
  HeldRole,
  loadModel,
  type RelationOf,
  type Relations,
  sameModel,
  SpaceRole,
} from "./model.ts"
import { maxTuplesPerWrite, OpenFga, type ReadFilter, type TuplesRefused } from "./OpenFga.ts"
import {
  type FgaObject,
  Grantee,
  type GranteeFor,
  Obj,
  type ObjectOf,
  type RelationsOf,
  renderObject,
  type RoleScope,
  type TupleKey,
  Tuples,
  type VisibilityGrant,
} from "./tuples.ts"

// A tuple's identity in OpenFGA: one tuple per user, relation and object.
const keyString = (t: TupleKey): string => `${t.object}#${t.relation}@${t.user}`

// A tuple's condition, in one form for comparison.
const conditionOf = (t: TupleKey): string =>
  t.condition === undefined
    ? ""
    : JSON.stringify([t.condition.name, Object.entries(t.condition.context ?? {}).sort(([a], [b]) => (a < b ? -1 : 1))])

// One tuple per key; the last one given wins.
const uniqueKeys = (tuples: ReadonlyArray<TupleKey>): ReadonlyArray<TupleKey> => [
  ...new Map(tuples.map((t) => [keyString(t), t])).values(),
]

export interface CheckOptions {
  // Values for the model's conditions. `current_time` is set from Effect's
  // Clock unless given here, so TestClock decides when an auditor expires.
  readonly context?: Readonly<Record<string, Schema.Json>>
  // Tuples that count for this check only and are not stored.
  readonly contextualTuples?: ReadonlyArray<TupleKey>
}

export interface TupleChanges {
  readonly writes?: ReadonlyArray<TupleKey>
  readonly deletes?: ReadonlyArray<TupleKey>
}

export class Authz extends Context.Service<
  Authz,
  {
    readonly storeId: string
    readonly modelId: string

    // Does the user have the relation (a role or a permission) on the object?
    // The object may be of a core type or of a module's (D76): its type
    // names the relations it has.
    readonly check: <O extends FgaObject>(
      user: UserId,
      relation: NoInfer<RelationsOf<O>>,
      object: O,
      options?: CheckOptions,
    ) => Effect.Effect<boolean>

    // Like check, but fails with Forbidden when the answer is no.
    readonly require: <O extends FgaObject>(
      user: UserId,
      relation: NoInfer<RelationsOf<O>>,
      object: O,
      options?: CheckOptions,
    ) => Effect.Effect<void, Forbidden>

    // The objects of one type on which the user has the relation. For single
    // objects and short lists only: docs/authz.md explains why entry lists
    // come from the database.
    readonly listObjects: <T extends FgaType>(
      user: UserId,
      relation: RelationOf<T>,
      type: T,
      options?: CheckOptions,
    ) => Effect.Effect<ReadonlyArray<ObjectOf<typeof Relations, T>>>

    // Idempotent: the store ends as asked however often they run. Writing a
    // tuple replaces a stored one with the same key and another condition,
    // such as an auditor's end date; deleting a missing one is not an error.
    // A change of at most 100 tuples that replaces no condition is atomic.
    // TuplesRefused (apply only): OpenFGA refused a tuple, such as a user it
    // cannot hold, and will refuse it again; a larger change may have been
    // applied in part. `write` and `delete` treat it as a defect.
    readonly write: (tuples: ReadonlyArray<TupleKey>) => Effect.Effect<void>
    readonly delete: (tuples: ReadonlyArray<TupleKey>) => Effect.Effect<void>
    readonly apply: (changes: TupleChanges) => Effect.Effect<void, TuplesRefused>
    readonly read: (filter: ReadFilter) => Effect.Effect<ReadonlyArray<TupleKey>>

    // Every role the user holds in a space and its ledger, for the command
    // log (D50): owner, organizer and participant on the space, treasurer
    // and auditor on the ledger. Held directly, through another role (an
    // owner is also organizer, and treasurer of the ledger), or through an
    // org role (org finance is an auditor). An auditor whose access has
    // expired holds nothing. `appRolesOf` gives the app's three roles (D46).
    // With contextual tuples, as if they were stored.
    readonly roles: (
      user: UserId,
      scope: RoleScope,
      options?: CheckOptions,
    ) => Effect.Effect<ReadonlyArray<HeldRole>>

    // Typed changes, built from `Tuples`.
    readonly grantRole: <R extends Role>(scope: RoleScope, role: R, grantee: GranteeFor<R>) => Effect.Effect<void>
    readonly revokeRole: <R extends Role>(scope: RoleScope, role: R, grantee: GranteeFor<R>) => Effect.Effect<void>
    // A member record of the space (D47), and a participant unless told not.
    readonly addMember: (
      space: SpaceId,
      member: MemberId,
      options?: { readonly participant?: boolean },
    ) => Effect.Effect<void>
    // An invite is claimed (D48): everything that names the member now
    // applies to the user.
    readonly claimMember: (member: MemberId, user: UserId) => Effect.Effect<void>
    readonly setVisibility: (ledger: LedgerId, grants: ReadonlyArray<VisibilityGrant>) => Effect.Effect<void>
    readonly clearVisibility: (ledger: LedgerId, grants: ReadonlyArray<VisibilityGrant>) => Effect.Effect<void>
  }
>()("egre/authz/Authz") {
  // The service over one store and model.
  static readonly make = Effect.fnUntraced(function* (storeId: string, modelId: string) {
    const fga = yield* OpenFga

    const contextOf = Effect.fnUntraced(function* (options: CheckOptions | undefined) {
      const given = options?.context ?? {}
      if (given["current_time"] !== undefined) return given
      const now = yield* DateTime.now
      return { ...given, current_time: DateTime.formatIso(now) }
    })

    const check = Effect.fn("Authz.check")(function* (
      user: UserId,
      relation: string,
      object: FgaObject,
      options?: CheckOptions,
    ) {
      yield* Effect.annotateCurrentSpan({ relation, object: object.type })
      return yield* fga.check(storeId, {
        modelId,
        tuple: { user: `user:${user}`, relation, object: renderObject(object) },
        context: yield* contextOf(options),
        contextualTuples: options?.contextualTuples ?? [],
      })
    })

    const require = Effect.fn("Authz.require")(function* (
      user: UserId,
      relation: string,
      object: FgaObject,
      options?: CheckOptions,
    ) {
      const allowed = yield* check(user, relation, object, options)
      if (!allowed) return yield* new Forbidden({ action: relation, object: renderObject(object) })
    })

    const listObjects = Effect.fn("Authz.listObjects")(function* (
      user: UserId,
      relation: string,
      type: FgaType,
      options?: CheckOptions,
    ) {
      const objects = yield* fga.listObjects(storeId, {
        modelId,
        user: `user:${user}`,
        relation,
        type,
        context: yield* contextOf(options),
        contextualTuples: options?.contextualTuples ?? [],
      })
      const prefix = `${type}:`
      return objects.flatMap((o) =>
        o.startsWith(prefix) ? [{ type, id: o.slice(prefix.length) } as FgaObject] : [],
      )
    })

    // Does the store hold the tuple's key with another condition? Only the
    // relations that take a condition can, so only those are read.
    const storedOtherwise = Effect.fnUntraced(function* (tuple: TupleKey) {
      const type = tuple.object.slice(0, tuple.object.indexOf(":")) as FgaType
      const conditional: ReadonlyArray<string> = ConditionalRelations[type] ?? []
      if (!conditional.includes(tuple.relation)) return []
      const stored = yield* fga.read(storeId, { user: tuple.user, relation: tuple.relation, object: tuple.object })
      return stored.filter((t) => conditionOf(t) !== conditionOf(tuple))
    })

    // The store ends with the deletes gone and the writes present, as given,
    // whatever it held before and however large the change. A change goes in
    // one atomic call when it can. OpenFGA takes a key only once per call and
    // does not replace a tuple's condition, so a key that is stored with
    // another condition is deleted in a call of its own first. A larger
    // change goes in pieces of 100, deletes first: the model has no
    // exclusion, so no state in between grants more than the state before
    // (during the deletes) or the state after (during the writes). Every
    // piece is idempotent, so a retry is safe.
    const apply = Effect.fn("Authz.apply")(function* (changes: TupleChanges) {
      const writes = uniqueKeys(changes.writes ?? [])
      const written = new Set(writes.map(keyString))
      const replaced = (yield* Effect.forEach(writes, storedOtherwise, { concurrency: "unbounded" })).flat()
      // A key both deleted and written ends written; if it is stored with
      // another condition, it is in `replaced`.
      const deletes = uniqueKeys([...(changes.deletes ?? []).filter((t) => !written.has(keyString(t))), ...replaced])
      if (replaced.length === 0 && writes.length + deletes.length <= maxTuplesPerWrite) {
        return yield* fga.write(storeId, { modelId, writes, deletes })
      }
      for (let i = 0; i < deletes.length; i += maxTuplesPerWrite) {
        yield* fga.write(storeId, { modelId, writes: [], deletes: deletes.slice(i, i + maxTuplesPerWrite) })
      }
      for (let i = 0; i < writes.length; i += maxTuplesPerWrite) {
        yield* fga.write(storeId, { modelId, writes: writes.slice(i, i + maxTuplesPerWrite), deletes: [] })
      }
    })

    const write = (tuples: ReadonlyArray<TupleKey>) => Effect.orDie(apply({ writes: tuples }))
    const delete_ = (tuples: ReadonlyArray<TupleKey>) => Effect.orDie(apply({ deletes: tuples }))

    const read = Effect.fn("Authz.read")(function* (filter: ReadFilter) {
      return yield* fga.read(storeId, filter)
    })

    // A space role is checked on the space, a ledger role on the ledger.
    const spaceRoles: ReadonlySet<HeldRole> = new Set(SpaceRole.literals)
    const roles = Effect.fn("Authz.roles")(function* (user: UserId, scope: RoleScope, options?: CheckOptions) {
      const { ledger } = scope
      const all = HeldRole.literals.filter((role) => spaceRoles.has(role) || ledger !== undefined)
      const held = yield* Effect.forEach(
        all,
        (role) =>
          spaceRoles.has(role) || ledger === undefined
            ? check(user, role, Obj.space(scope.space), options)
            : check(user, role, Obj.ledger(ledger), options),
        { concurrency: all.length },
      )
      return all.filter((_, i) => held[i])
    })

    return Authz.of({
      storeId,
      modelId,
      check,
      require,
      listObjects: listObjects as Authz["Service"]["listObjects"],
      write,
      delete: delete_,
      apply,
      read,
      roles,
      grantRole: (scope, role, grantee) => write(Tuples.role(scope, role, grantee)),
      revokeRole: (scope, role, grantee) => delete_(Tuples.role(scope, role, grantee)),
      addMember: (space, member, options) =>
        write([
          ...Tuples.member(space, member),
          ...(options?.participant === false ? [] : Tuples.spaceRole(space, "participant", Grantee.member(member))),
        ]),
      claimMember: (member, user) => write(Tuples.claim(member, user)),
      setVisibility: (ledger, grants) => write(Tuples.visibility(ledger, grants)),
      clearVisibility: (ledger, grants) => delete_(Tuples.visibility(ledger, grants)),
    })
  })

  // Needs FgaConfig and OpenFga. Without FGA_MODEL_ID it writes
  // the model of fga.mod to the store, unless the latest model there is the same.
  static readonly layerNoDeps = Layer.effect(
    Authz,
    Effect.gen(function* () {
      const config = yield* FgaConfig
      const modelId = yield* Option.match(config.modelId, {
        onNone: () => ensureModel(config.storeId),
        onSome: Effect.succeed,
      })
      return yield* Authz.make(config.storeId, modelId)
    }),
  )

  // The application layer: config from the environment, fetch for HTTP.
  static readonly layer = Authz.layerNoDeps.pipe(
    Layer.provide(OpenFga.layer),
    Layer.provide([FgaConfig.layer, FetchHttpClient.layer]),
  )

  // A new store with the model of fga.mod written to it, deleted when the layer is
  // released. Needs an OpenFga, such as the test container from
  // "@egre/authz/testing". Build it once per test for a clean store.
  static readonly layerTest = Layer.effect(
    Authz,
    Effect.gen(function* () {
      const fga = yield* OpenFga
      const storeId = yield* Effect.acquireRelease(fga.createStore("egre-test"), (id) => fga.deleteStore(id))
      const modelId = yield* fga.writeModel(storeId, yield* loadModel())
      return yield* Authz.make(storeId, modelId)
    }),
  )
}

// Write the model of fga.mod to the store unless the latest model there is the
// same, and return the id of the model to use.
export const ensureModel = Effect.fn("Authz.ensureModel")(function* (storeId: string) {
  const fga = yield* OpenFga
  const model = yield* loadModel()
  const latest = yield* fga.latestModel(storeId)
  if (Option.isSome(latest) && (yield* sameModel(latest.value.model, model))) return latest.value.id
  return yield* fga.writeModel(storeId, model)
})
