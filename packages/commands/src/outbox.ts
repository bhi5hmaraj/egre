// The permission outbox (D31): tuple changes are stored with the command that
// made them and sent to OpenFGA after commit.
//
// `enqueue` writes one row inside the running command's transaction, so the
// row exists exactly when the command committed. `drain` sends the unsent
// rows in id order with Authz.apply and marks each one sent. It converges
// however often it runs and wherever an earlier run stopped:
//  - each row is sent and marked in one transaction that holds an advisory
//    lock, so two drains never interleave and a row is never sent after a
//    later one;
//  - the lowest unsent row is read after the lock is taken, so a drain never
//    acts on what an earlier drain has already marked;
//  - a crash between the send and the mark leaves the row unsent, and OpenFGA
//    ignores a duplicate write or a missing delete, so sending it again
//    changes nothing.
import { Authz, TupleKey } from "@egre/authz"
import { Db } from "@egre/db"
import { Context, Effect, Layer, Schedule, Schema } from "effect"
import { SqlClient } from "effect/sql"
import type { TupleChange } from "./contract.ts"

const Tuples = Schema.Array(TupleKey)
const encodeTuples = Schema.encodeSync(Tuples)
const decodeTuples = Schema.decodeUnknownSync(Tuples)

// The key of the advisory lock that only one drain holds at a time.
const drainLock = 7_302_514_001

export class AuthzOutbox extends Context.Service<AuthzOutbox, {
  // Stores the changes for the running command. Call it inside
  // Db.withCommand: the row takes its command id from the transaction.
  readonly enqueue: (changes: {
    readonly writes?: ReadonlyArray<TupleChange>
    readonly deletes?: ReadonlyArray<TupleChange>
  }) => Effect.Effect<void>
  // Sends every unsent row, oldest first, and returns how many it sent.
  readonly drain: Effect.Effect<number>
}>()("egre/commands/AuthzOutbox") {
  static readonly layer = Layer.effect(
    AuthzOutbox,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const db = yield* Db
      const authz = yield* Authz

      const enqueue = Effect.fn("AuthzOutbox.enqueue")(function* (changes: {
        readonly writes?: ReadonlyArray<TupleChange>
        readonly deletes?: ReadonlyArray<TupleChange>
      }) {
        const writes = changes.writes ?? []
        const deletes = changes.deletes ?? []
        if (writes.length === 0 && deletes.length === 0) return
        yield* sql`
          INSERT INTO authz_outbox (writes, deletes)
          VALUES (${JSON.stringify(encodeTuples(writes))}::jsonb, ${JSON.stringify(encodeTuples(deletes))}::jsonb)`
      }, Effect.orDie)

      // Sends the oldest unsent row, if there is one. True if it sent one.
      const sendOne = db.transaction(
        Effect.gen(function* () {
          yield* sql`SELECT pg_advisory_xact_lock(${drainLock})`
          const rows = yield* sql<{ id: string; writes: unknown; deletes: unknown }>`
            SELECT id::text AS id, writes, deletes FROM authz_outbox
            WHERE sent_at IS NULL ORDER BY id LIMIT 1`
          const row = rows[0]
          if (row === undefined) return false
          yield* authz.apply({ writes: decodeTuples(row.writes), deletes: decodeTuples(row.deletes) })
          yield* sql`UPDATE authz_outbox SET sent_at = now() WHERE id = ${row.id}`
          return true
        }).pipe(Effect.orDie),
      )

      const drain = Effect.gen(function* () {
        let sent = 0
        while (yield* sendOne) sent += 1
        return sent
      }).pipe(Effect.withSpan("AuthzOutbox.drain"))

      return AuthzOutbox.of({ enqueue, drain })
    }),
  )

  // Drains every second for the life of the scope, for rows whose command
  // could not wait (OpenFGA was down) or whose process stopped before it
  // drained. A failed round is logged and the next round tries again.
  static readonly layerBackground = Layer.effectDiscard(
    Effect.gen(function* () {
      const outbox = yield* AuthzOutbox
      yield* outbox.drain.pipe(
        Effect.catchCause((cause) => Effect.logWarning("The authz outbox could not drain", cause)),
        Effect.repeat(Schedule.spaced("1 second")),
        Effect.forkScoped,
      )
    }),
  )
}
