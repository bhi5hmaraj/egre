import {
  Conflict,
  Ids,
  ModuleId,
  NotFound,
  type OrgId,
  type Slug,
  Space,
  SpaceId,
  type SpaceKind,
  type SpaceStatus,
} from "@egre/domain"
import { Context, Effect, Layer, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { firstRow, isForeignKeyViolation, isUniqueViolation } from "./internal.ts"

export interface NewSpace {
  readonly orgId: OrgId
  readonly kind: SpaceKind
  readonly slug: Slug
  readonly name: string
}

// Events and groups (D74). A space owns its members and invites; a module
// keeps its own records for a space in its own tables.
export class Spaces extends Context.Service<Spaces, {
  // Conflict: the org already has a space with this slug.
  readonly create: (input: NewSpace) => Effect.Effect<Space, Conflict>
  readonly get: (id: SpaceId) => Effect.Effect<Space, NotFound>
  readonly findBySlug: (orgId: OrgId, slug: Slug) => Effect.Effect<Space, NotFound>
  readonly rename: (id: SpaceId, name: string) => Effect.Effect<Space, NotFound>
  readonly setStatus: (id: SpaceId, status: SpaceStatus) => Effect.Effect<Space, NotFound>
  // The modules the space has turned on, in the order it turned them on
  // (D76). None for a space that does not exist.
  readonly modules: (id: SpaceId) => Effect.Effect<ReadonlyArray<ModuleId>>
  // Records that the space turned the module on, under the running command.
  // Conflict: it is on already. NotFound: there is no such space.
  readonly enableModule: (id: SpaceId, module: ModuleId) => Effect.Effect<void, Conflict | NotFound>
}>()("egre/db/Spaces") {
  static readonly layer = Layer.effect(
    Spaces,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const ids = yield* Ids

      const columns = sql.literal("id, org_id, kind, slug, name, status")

      const notFound = (id: string) => new NotFound({ resource: "space", id })

      const create = Effect.fn("Spaces.create")(function* (input: NewSpace) {
        const id = SpaceId.make(yield* ids.next)
        const rows = yield* sql`
          INSERT INTO spaces ${sql.insert({ id, orgId: input.orgId, kind: input.kind, slug: input.slug, name: input.name })}
          RETURNING ${columns}`.pipe(
          Effect.catchIf(isUniqueViolation("spaces_slug_unique"), () =>
            Effect.fail(new Conflict({ message: `A space with slug "${input.slug}" already exists` })),
          ),
          Effect.catchTag("SqlError", Effect.die),
        )
        return yield* Effect.orDie(Schema.decodeUnknownEffect(Space)(rows[0]))
      })

      const get = Effect.fn("Spaces.get")(function* (id: SpaceId) {
        const rows = yield* Effect.orDie(sql`SELECT ${columns} FROM spaces WHERE id = ${id}`)
        return yield* firstRow(Space, rows, () => notFound(id))
      })

      const findBySlug = Effect.fn("Spaces.findBySlug")(function* (orgId: OrgId, slug: Slug) {
        const rows = yield* Effect.orDie(sql`SELECT ${columns} FROM spaces WHERE org_id = ${orgId} AND slug = ${slug}`)
        return yield* firstRow(Space, rows, () => notFound(slug))
      })

      const rename = Effect.fn("Spaces.rename")(function* (id: SpaceId, name: string) {
        const rows = yield* Effect.orDie(sql`UPDATE spaces SET name = ${name} WHERE id = ${id} RETURNING ${columns}`)
        return yield* firstRow(Space, rows, () => notFound(id))
      })

      const setStatus = Effect.fn("Spaces.setStatus")(function* (id: SpaceId, status: SpaceStatus) {
        const rows = yield* Effect.orDie(
          sql`UPDATE spaces SET status = ${status} WHERE id = ${id} RETURNING ${columns}`,
        )
        return yield* firstRow(Space, rows, () => notFound(id))
      })

      const decodeModules = Schema.decodeUnknownEffect(Schema.Array(ModuleId))

      const modules = Effect.fn("Spaces.modules")(function* (id: SpaceId) {
        const rows = yield* sql<{ module: string }>`
          SELECT module FROM space_modules WHERE space_id = ${id} ORDER BY enabled_at, module`
        return yield* decodeModules(rows.map((row) => row.module))
      }, Effect.orDie)

      const enableModule = Effect.fn("Spaces.enableModule")(function* (id: SpaceId, module: ModuleId) {
        yield* sql`INSERT INTO space_modules ${sql.insert({ spaceId: id, module })}`.pipe(
          Effect.catchIf(isUniqueViolation("space_modules_once"), () =>
            Effect.fail(new Conflict({ message: `The module "${module}" is on in this space already` })),
          ),
          Effect.catchIf(isForeignKeyViolation("space_modules_space_id_fkey"), () => Effect.fail(notFound(id))),
          Effect.catchTag("SqlError", Effect.die),
        )
      })

      return Spaces.of({ create, get, findBySlug, rename, setStatus, modules, enableModule })
    }),
  )
}
