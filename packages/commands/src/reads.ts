// The spaces a person can open, for a client's first screens: which spaces
// are theirs, and what each has turned on. These are reads, not commands:
// they are not logged and change nothing, but like the read commands they
// ask OpenFGA who may see what (D7), and they run in a READ ONLY
// transaction. The core names no module: each module that is on in a space
// shows itself through its `view` (D76), as plain JSON that the app types at
// its edge.
import { Authz, heldRolesWith, type RelationTable } from "@egre/authz"
import { Db, Members, Spaces } from "@egre/db"
import { type Actor, Forbidden, Ids, Space, SpaceId, Unauthenticated, type UserId } from "@egre/domain"
import { Context, Effect, Layer, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { EnabledModules } from "./catalog.ts"
import type { EgreModule } from "./module.ts"

// One space as its people see it: the space, the roles the viewer holds in
// it (D50; none for a claimed member who holds no role), and what each
// module it has turned on shows, by module id, in the order they were
// turned on: the module's `view`, or null for a module with none.
export const SpaceView = Schema.Struct({
  space: Space,
  roles: Schema.Array(Schema.String),
  modules: EnabledModules,
})
export type SpaceView = typeof SpaceView.Type

export class SpaceReader extends Context.Service<SpaceReader, {
  // The spaces where the actor's user holds a role, the core's or a
  // module's, or is a claimed member (D47), newest first. Only those: the
  // list is built from the user's own relations, so it names no other
  // space. Unauthenticated for a system actor, which is no one.
  readonly list: (actor: Actor) => Effect.Effect<ReadonlyArray<SpaceView>, Unauthenticated>
  // One of those spaces. Forbidden for any other, whether or not it exists,
  // so a stranger learns nothing about it.
  readonly get: (actor: Actor, spaceId: SpaceId) => Effect.Effect<SpaceView, Forbidden | Unauthenticated>
}>()("egre/commands/SpaceReader") {
  // Over the core's database services and Authz. `modules` are the app's,
  // for their roles and their views. Keep the layer in a constant.
  static readonly layer = (modules: ReadonlyArray<EgreModule>) =>
    Layer.effect(
      SpaceReader,
      Effect.gen(function* () {
        const authz = yield* Authz
        const db = yield* Db
        const sql = yield* SqlClient.SqlClient
        const spaces = yield* Spaces
        const members = yield* Members
        const ids = yield* Ids
        const roles = heldRolesWith(modules.flatMap((module) => module.roles))
        const views = new Map(modules.map((module) => [module.id, module.view] as const))
        // The space's relations as OpenFGA has them, the modules' included.
        const relations = { space: roles } as const satisfies RelationTable
        const core = Context.make(SqlClient.SqlClient, sql).pipe(
          Context.add(Ids, ids),
          Context.add(Spaces, spaces),
          Context.add(Members, members),
        )

        const userOf = (actor: Actor): Effect.Effect<UserId, Unauthenticated> => {
          switch (actor._tag) {
            case "user":
              return Effect.succeed(actor.userId)
            case "agent":
              return Effect.succeed(actor.onBehalfOf)
            case "system":
              return Effect.fail(new Unauthenticated())
          }
        }

        const readOnly = <A, E>(self: Effect.Effect<A, E>) =>
          db.transaction(Effect.andThen(sql`SET TRANSACTION READ ONLY`.pipe(Effect.orDie), self))

        // The space and what its modules show, in one snapshot.
        const viewOf = (spaceId: SpaceId, held: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const space = yield* spaces.get(spaceId).pipe(Effect.orDie)
            const on = yield* spaces.modules(spaceId)
            const shown = yield* Effect.forEach(on, (module) => {
              const view = views.get(module)
              return view === undefined ? Effect.succeed(null) : Effect.provideContext(view(spaceId), core)
            })
            return { space, roles: held, modules: Object.fromEntries(on.map((m, i) => [m, shown[i]])) }
          })

        const list = Effect.fn("SpaceReader.list")(function* (actor: Actor) {
          const userId = yield* userOf(actor)
          // TD34: one ListObjects per role, at most 1,000 spaces each.
          const byRole = yield* Effect.forEach(
            roles,
            (role) => authz.listObjects(relations, userId, role, "space"),
            { concurrency: "unbounded" },
          )
          const held = new Map<SpaceId, Array<string>>()
          roles.forEach((role, i) => {
            for (const object of byRole[i]!) {
              const id = SpaceId.make(object.id)
              held.set(id, [...(held.get(id) ?? []), role])
            }
          })
          return yield* readOnly(
            Effect.gen(function* () {
              for (const id of yield* members.spacesOf(userId)) if (!held.has(id)) held.set(id, [])
              // Ids are UUIDv7, so the newest space sorts last.
              const newestFirst = [...held.keys()].sort().reverse()
              return yield* Effect.forEach(newestFirst, (id) => viewOf(id, held.get(id)!))
            }),
          )
        })

        const get = Effect.fn("SpaceReader.get")(function* (actor: Actor, spaceId: SpaceId) {
          const userId = yield* userOf(actor)
          const held = yield* authz.roles(userId, spaceId, roles)
          return yield* readOnly(
            Effect.gen(function* () {
              if (held.length === 0) {
                const claimed = yield* members.spacesOf(userId)
                if (!claimed.includes(spaceId)) {
                  return yield* new Forbidden({ action: "view", object: `space:${spaceId}` })
                }
              }
              return yield* viewOf(spaceId, held)
            }),
          )
        })

        return SpaceReader.of({ list, get })
      }),
    )
}
