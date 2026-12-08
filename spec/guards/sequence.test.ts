// D3, D56, invariant 3: entry numbers in a ledger have no gaps and no
// repeats, even with many writers at once. Postgres orders them: a trigger on
// entries takes the ledger's next number with UPDATE ... RETURNING, which
// holds the row lock until commit. The app cannot move the number itself.
import { Books } from "@egre/accounting"
import { accountingTestDatabase } from "@egre/accounting/testing"
import { Ledgers } from "@egre/db"
import { PgTestServer } from "@egre/db/testing"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"
import {
  append,
  makeLedger,
  makeMember,
  newEntry,
  pgError,
  posting,
  rawCommand,
  rawEntry,
  rawId,
  spend,
} from "./fixtures.ts"

layer(PgTestServer.layer)("guard: gapless entry numbers", (it) => {
  it.layer(accountingTestDatabase, { buildPerTest: true })((it) => {
    it.effect("20 concurrent appends get the numbers 1 to 20, once each", () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger()
        const appended = yield* Effect.forEach(
          Array.from({ length: 20 }, (_, i) => i + 1),
          (i) => append(ledger.id, spend(i * 100)),
          { concurrency: "unbounded" },
        )
        assert.deepStrictEqual(
          appended.map((e) => e.seq).sort((a, b) => a - b),
          Array.from({ length: 20 }, (_, i) => i + 1),
        )
        const books = yield* Books
        const stored = yield* books.list(ledger.id)
        assert.deepStrictEqual(
          stored.map((e) => e.seq),
          Array.from({ length: 20 }, (_, i) => i + 1),
        )
        const sql = yield* SqlClient.SqlClient
        const next = yield* sql<{ nextSeq: number }>`SELECT next_seq FROM ledgers WHERE id = ${ledger.id}`
        assert.strictEqual(next[0]!.nextSeq, 21)
      }))

    it.effect("two ledgers number their entries separately", () =>
      Effect.gen(function* () {
        const a = yield* makeLedger("a")
        const b = yield* makeLedger("b")
        yield* Effect.forEach([a, b, a, b, a], (l) => append(l.id, spend(100)), { concurrency: "unbounded" })
        const books = yield* Books
        assert.deepStrictEqual((yield* books.list(a.id)).map((e) => e.seq), [1, 2, 3])
        assert.deepStrictEqual((yield* books.list(b.id)).map((e) => e.seq), [1, 2])
      }))

    it.effect("a failed append gives its number back", () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger("one")
        const other = yield* makeLedger("other")
        const stranger = yield* makeMember(other.id, "ravi")
        yield* append(ledger.id, spend(100))
        // The member belongs to another ledger: refused after the number was taken.
        const error = yield* append(
          ledger.id,
          newEntry([posting("Expenses:Food", 100), posting("Assets:Members:ravi", -100, stranger.id)]),
        ).pipe(Effect.flip)
        assert.strictEqual(error._tag, "InvalidEntry")
        const next = yield* append(ledger.id, spend(200))
        assert.strictEqual(next.seq, 2)
      }))

    it.effect("a closed ledger takes no entries", () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger()
        const ledgers = yield* Ledgers
        yield* ledgers.setStatus(ledger.id, "closed")
        const error = yield* append(ledger.id, spend(100)).pipe(Effect.flip)
        assert.strictEqual(error._tag, "PeriodClosed")
      }))

    it.effect("the database refuses a repeated number in one ledger", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const ledger = yield* makeLedger()
        yield* append(ledger.id, spend(100))
        const error = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* rawCommand(rawId())
              yield* rawEntry({ id: rawId(), ledgerId: ledger.id, seq: 1, amounts: [5, -5] })
            }),
          )
          .pipe(Effect.flip)
        const pg = pgError(error)
        assert.strictEqual(pg.reason, "UniqueViolation")
        assert.strictEqual(pg.constraint, "entries_seq_unique")
      }))

    it.effect("an entry outside a command is refused", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const ledger = yield* makeLedger()
        const error = yield* sql
          .withTransaction(rawEntry({ id: rawId(), ledgerId: ledger.id, seq: 1, amounts: [5, -5] }))
          .pipe(Effect.flip)
        const pg = pgError(error)
        // command_id is NOT NULL and defaults to egre.command_id.
        assert.strictEqual(pg.code, "23502")
        assert.match(pg.message ?? "", /command_id/)
      }))

    it.effect("an entry whose command has no log row is refused at commit", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const ledger = yield* makeLedger()
        const error = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* sql`SELECT set_config('egre.command_id', ${rawId()}, true)`
              yield* rawEntry({ id: rawId(), ledgerId: ledger.id, seq: 1, amounts: [5, -5] })
            }),
          )
          .pipe(Effect.flip)
        const pg = pgError(error)
        assert.strictEqual(pg.code, "23503")
        assert.strictEqual(pg.constraint, "entries_command_fk")
      }))
  })
})
