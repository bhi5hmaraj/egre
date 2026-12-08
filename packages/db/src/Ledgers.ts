import {
  Conflict,
  Ids,
  Ledger,
  type LedgerId,
  type LedgerKind,
  type LedgerStatus,
  NotFound,
  type OrgId,
  type Slug,
} from "@egre/domain"
import { Context, Effect, Layer, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { firstRow, isUniqueViolation } from "./internal.ts"

export interface NewLedger {
  readonly orgId: OrgId
  readonly kind: LedgerKind
  readonly slug: Slug
  readonly name: string
}

export class Ledgers extends Context.Service<Ledgers, {
  // Conflict: the org already has a ledger with this slug.
  readonly create: (input: NewLedger) => Effect.Effect<Ledger, Conflict>
  readonly get: (id: LedgerId) => Effect.Effect<Ledger, NotFound>
  readonly findBySlug: (orgId: OrgId, slug: Slug) => Effect.Effect<Ledger, NotFound>
  readonly rename: (id: LedgerId, name: string) => Effect.Effect<Ledger, NotFound>
  readonly setStatus: (id: LedgerId, status: LedgerStatus) => Effect.Effect<Ledger, NotFound>
}>()("egre/db/Ledgers") {
  static readonly layer = Layer.effect(
    Ledgers,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const ids = yield* Ids

      const columns = sql.literal("id, org_id, kind, slug, name, currency, status")

      const notFound = (id: string) => new NotFound({ resource: "ledger", id })

      const create = Effect.fn("Ledgers.create")(function* (input: NewLedger) {
        const id = yield* ids.next
        const rows = yield* sql`
          INSERT INTO ledgers ${sql.insert({ id, orgId: input.orgId, kind: input.kind, slug: input.slug, name: input.name })}
          RETURNING ${columns}`.pipe(
          Effect.catchIf(isUniqueViolation("ledgers_slug_unique"), () =>
            Effect.fail(new Conflict({ message: `A ledger with slug "${input.slug}" already exists` })),
          ),
          Effect.catchTag("SqlError", Effect.die),
        )
        return yield* Effect.orDie(Schema.decodeUnknownEffect(Ledger)(rows[0]))
      })

      const get = Effect.fn("Ledgers.get")(function* (id: LedgerId) {
        const rows = yield* Effect.orDie(sql`SELECT ${columns} FROM ledgers WHERE id = ${id}`)
        return yield* firstRow(Ledger, rows, () => notFound(id))
      })

      const findBySlug = Effect.fn("Ledgers.findBySlug")(function* (orgId: OrgId, slug: Slug) {
        const rows = yield* Effect.orDie(sql`SELECT ${columns} FROM ledgers WHERE org_id = ${orgId} AND slug = ${slug}`)
        return yield* firstRow(Ledger, rows, () => notFound(slug))
      })

      const rename = Effect.fn("Ledgers.rename")(function* (id: LedgerId, name: string) {
        const rows = yield* Effect.orDie(sql`UPDATE ledgers SET name = ${name} WHERE id = ${id} RETURNING ${columns}`)
        return yield* firstRow(Ledger, rows, () => notFound(id))
      })

      const setStatus = Effect.fn("Ledgers.setStatus")(function* (id: LedgerId, status: LedgerStatus) {
        const rows = yield* Effect.orDie(
          sql`UPDATE ledgers SET status = ${status} WHERE id = ${id} RETURNING ${columns}`,
        )
        return yield* firstRow(Ledger, rows, () => notFound(id))
      })

      return Ledgers.of({ create, get, findBySlug, rename, setStatus })
    }),
  )
}
