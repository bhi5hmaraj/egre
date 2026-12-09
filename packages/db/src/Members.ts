import { Conflict, type Email, type Handle, Ids, Member, MemberId, NotFound, SpaceId, type UserId } from "@egre/domain"
import { Context, Effect, Layer, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { firstRow, isForeignKeyViolation, isUniqueViolation } from "./internal.ts"

export interface NewMember {
  readonly spaceId: SpaceId
  readonly handle: Handle
  readonly displayName: string
  readonly email: Email | null
}

export interface MemberChanges {
  readonly displayName?: string
  readonly email?: Email | null
}

// People in a space, before and after they sign up (D47, D74).
export class Members extends Context.Service<Members, {
  // NotFound: no such space. Conflict: the handle is taken in this space.
  readonly create: (input: NewMember) => Effect.Effect<Member, Conflict | NotFound>
  readonly get: (id: MemberId) => Effect.Effect<Member, NotFound>
  readonly list: (spaceId: SpaceId) => Effect.Effect<ReadonlyArray<Member>>
  readonly findByHandle: (spaceId: SpaceId, handle: Handle) => Effect.Effect<Member, NotFound>
  readonly findByUser: (spaceId: SpaceId, userId: UserId) => Effect.Effect<Member, NotFound>
  // The spaces where the user is a claimed member (D47), each once.
  readonly spacesOf: (userId: UserId) => Effect.Effect<ReadonlyArray<SpaceId>>
  readonly update: (id: MemberId, changes: MemberChanges) => Effect.Effect<Member, NotFound>
  // Links the member to a user (D47). Linking again to the same user does
  // nothing. Conflict: the member belongs to another user, or the user
  // already has a member in this space (D50).
  readonly linkUser: (id: MemberId, userId: UserId) => Effect.Effect<Member, NotFound | Conflict>
}>()("egre/db/Members") {
  static readonly layer = Layer.effect(
    Members,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const ids = yield* Ids

      const columns = sql.literal("id, space_id, handle, display_name, email, user_id")
      const decodeAll = Schema.decodeUnknownEffect(Schema.Array(Member))
      const notFound = (id: string) => new NotFound({ resource: "member", id })

      const create = Effect.fn("Members.create")(function* (input: NewMember) {
        const id = MemberId.make(yield* ids.next)
        const rows = yield* sql`
          INSERT INTO members ${sql.insert({ id, spaceId: input.spaceId, handle: input.handle, displayName: input.displayName, email: input.email })}
          RETURNING ${columns}`.pipe(
          Effect.catchIf(isUniqueViolation("members_handle_unique"), () =>
            Effect.fail(new Conflict({ message: `The handle "${input.handle}" is taken in this space` })),
          ),
          Effect.catchIf(isForeignKeyViolation("members_space_id_fkey"), () =>
            Effect.fail(new NotFound({ resource: "space", id: input.spaceId })),
          ),
          Effect.catchTag("SqlError", Effect.die),
        )
        return yield* firstRow(Member, rows, () => notFound(id))
      })

      const get = Effect.fn("Members.get")(function* (id: MemberId) {
        const rows = yield* Effect.orDie(sql`SELECT ${columns} FROM members WHERE id = ${id}`)
        return yield* firstRow(Member, rows, () => notFound(id))
      })

      const list = Effect.fn("Members.list")(function* (spaceId: SpaceId) {
        const rows = yield* sql`SELECT ${columns} FROM members WHERE space_id = ${spaceId} ORDER BY handle`
        return yield* decodeAll(rows)
      }, Effect.orDie)

      const findByHandle = Effect.fn("Members.findByHandle")(function* (spaceId: SpaceId, handle: Handle) {
        const rows = yield* Effect.orDie(
          sql`SELECT ${columns} FROM members WHERE space_id = ${spaceId} AND handle = ${handle}`,
        )
        return yield* firstRow(Member, rows, () => notFound(handle))
      })

      const findByUser = Effect.fn("Members.findByUser")(function* (spaceId: SpaceId, userId: UserId) {
        const rows = yield* Effect.orDie(
          sql`SELECT ${columns} FROM members WHERE space_id = ${spaceId} AND user_id = ${userId}`,
        )
        return yield* firstRow(Member, rows, () => notFound(userId))
      })

      const update = Effect.fn("Members.update")(function* (id: MemberId, changes: MemberChanges) {
        const set: Record<string, unknown> = {}
        if (changes.displayName !== undefined) set.displayName = changes.displayName
        if (changes.email !== undefined) set.email = changes.email
        if (Object.keys(set).length === 0) return yield* get(id)
        const rows = yield* Effect.orDie(
          sql`UPDATE members SET ${sql.update(set)} WHERE id = ${id} RETURNING ${columns}`,
        )
        return yield* firstRow(Member, rows, () => notFound(id))
      })

      const linkUser = Effect.fn("Members.linkUser")(function* (id: MemberId, userId: UserId) {
        const rows = yield* sql`
          UPDATE members SET user_id = ${userId}
          WHERE id = ${id} AND (user_id IS NULL OR user_id = ${userId})
          RETURNING ${columns}`.pipe(
          Effect.catchIf(isUniqueViolation("members_user_unique"), () =>
            Effect.fail(new Conflict({ message: "The user already has a member in this space" })),
          ),
          Effect.catchTag("SqlError", Effect.die),
        )
        if (rows.length > 0) return yield* firstRow(Member, rows, () => notFound(id))
        yield* get(id)
        return yield* new Conflict({ message: "The member belongs to another user" })
      })

      const decodeSpaceIds = Schema.decodeUnknownEffect(Schema.Array(SpaceId))

      const spacesOf = Effect.fn("Members.spacesOf")(function* (userId: UserId) {
        const rows = yield* sql<{ spaceId: string }>`
          SELECT DISTINCT space_id FROM members WHERE user_id = ${userId} ORDER BY space_id`
        return yield* decodeSpaceIds(rows.map((row) => row.spaceId))
      }, Effect.orDie)

      return Members.of({ create, get, list, findByHandle, findByUser, spacesOf, update, linkUser })
    }),
  )
}
