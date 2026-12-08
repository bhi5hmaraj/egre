import { LedgerSpaces } from "@egre/commands"
import { firstRow, isUniqueViolation } from "@egre/db"
import { Conflict, Ids, LedgerId, NotFound, type SpaceId } from "@egre/domain"
import { Context, Effect, Layer, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { Ledger, type LedgerStatus } from "./records.ts"

// The ledgers in accounting.ledgers: the books of a space (D74). The entry
// counter is the database's (accounting.entry_number), so it is not here.
export class Ledgers extends Context.Service<Ledgers, {
  // Conflict: the space has a ledger already (one per space for now).
  readonly create: (spaceId: SpaceId) => Effect.Effect<Ledger, Conflict>
  readonly get: (id: LedgerId) => Effect.Effect<Ledger, NotFound>
  readonly findBySpace: (spaceId: SpaceId) => Effect.Effect<Ledger, NotFound>
  readonly setStatus: (id: LedgerId, status: LedgerStatus) => Effect.Effect<Ledger, NotFound>
}>()("egre/accounting/Ledgers") {
  static readonly layer = Layer.effect(
    Ledgers,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const ids = yield* Ids

      const columns = sql.literal("id, space_id, currency, status")
      const notFound = (id: string) => new NotFound({ resource: "ledger", id })

      const create = Effect.fn("Ledgers.create")(function* (spaceId: SpaceId) {
        const id = LedgerId.make(yield* ids.next)
        const rows = yield* sql`
          INSERT INTO accounting.ledgers ${sql.insert({ id, spaceId })} RETURNING ${columns}`.pipe(
          Effect.catchIf(isUniqueViolation("ledgers_space_unique"), () =>
            Effect.fail(new Conflict({ message: "The space has a ledger already" })),
          ),
          Effect.catchTag("SqlError", Effect.die),
        )
        return yield* Effect.orDie(Schema.decodeUnknownEffect(Ledger)(rows[0]))
      })

      const get = Effect.fn("Ledgers.get")(function* (id: LedgerId) {
        const rows = yield* Effect.orDie(sql`SELECT ${columns} FROM accounting.ledgers WHERE id = ${id}`)
        return yield* firstRow(Ledger, rows, () => notFound(id))
      })

      const findBySpace = Effect.fn("Ledgers.findBySpace")(function* (spaceId: SpaceId) {
        const rows = yield* Effect.orDie(sql`SELECT ${columns} FROM accounting.ledgers WHERE space_id = ${spaceId}`)
        return yield* firstRow(Ledger, rows, () => notFound(spaceId))
      })

      const setStatus = Effect.fn("Ledgers.setStatus")(function* (id: LedgerId, status: LedgerStatus) {
        const rows = yield* Effect.orDie(
          sql`UPDATE accounting.ledgers SET status = ${status} WHERE id = ${id} RETURNING ${columns}`,
        )
        return yield* firstRow(Ledger, rows, () => notFound(id))
      })

      return Ledgers.of({ create, get, findBySpace, setStatus })
    }),
  )
}

// The S4 bridge, over Ledgers (packages/commands/src/bridge.ts). S5 deletes
// it with the bridge.
export const ledgerSpacesLayer = Layer.effect(
  LedgerSpaces,
  Effect.gen(function* () {
    const ledgers = yield* Ledgers
    return LedgerSpaces.of({
      spaceOf: (ledgerId) => Effect.map(ledgers.get(ledgerId), (l) => l.spaceId),
      ledgerOf: (spaceId) => Effect.map(ledgers.findBySpace(spaceId), (l) => l.id),
      // A new space has no ledger, so a Conflict is a bug.
      open: (spaceId) => Effect.map(Effect.orDie(ledgers.create(spaceId)), (l) => l.id),
    })
  }),
)
