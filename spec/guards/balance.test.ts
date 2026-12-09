// D61, invariant 1: the postings of every entry sum to zero. Postgres checks
// it at commit with a deferred constraint trigger, so a bug in the app cannot
// store an unbalanced entry.
import { Books } from "@egre/accounting"
import { accountingTestDatabase } from "@egre/accounting/testing"
import { PgTestServer } from "@egre/db/testing"
import { assert, layer } from "@effect/vitest"
import { Effect, Ref } from "effect"
import { SqlClient } from "effect/sql"
import { append, makeLedger, newEntry, pgError, posting, rawCommand, rawEntry, rawId } from "./fixtures.ts"

layer(PgTestServer.layer)("guard: entries balance", (it) => {
  it.layer(accountingTestDatabase, { buildPerTest: true })((it) => {
    // Inserts one raw entry as egre_app in its own transaction and returns
    // whether the body ran to the end, and how the transaction ended.
    const tryRawEntry = (amounts: ReadonlyArray<number>) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const ledger = yield* makeLedger()
        const bodyDone = yield* Ref.make(false)
        const exit = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* rawCommand(rawId())
              yield* rawEntry({ id: rawId(), ledgerId: ledger.id, seq: 1, amounts })
              yield* Ref.set(bodyDone, true)
            }),
          )
          .pipe(Effect.exit)
        const entries = yield* sql<{ n: number }>`SELECT count(*)::int AS n FROM accounting.entries`
        return { exit, bodyDone: yield* Ref.get(bodyDone), stored: entries[0]!.n }
      })

    it.effect("an unbalanced entry is rejected at commit", () =>
      Effect.gen(function* () {
        const { bodyDone, exit, stored } = yield* tryRawEntry([10_000, -9_000])
        // Every insert succeeded; the trigger fired at COMMIT.
        assert.isTrue(bodyDone)
        assert.isTrue(exit._tag === "Failure")
        const error = yield* Effect.flip(exit)
        const pg = pgError(error)
        assert.strictEqual(pg.code, "23514")
        assert.strictEqual(pg.constraint, "entry_balanced")
        assert.match(pg.message ?? "", /unbalanced: its postings sum to 1000/)
        assert.strictEqual(stored, 0)
      }))

    it.effect("an entry with one posting is rejected at commit", () =>
      Effect.gen(function* () {
        const { bodyDone, exit, stored } = yield* tryRawEntry([0])
        assert.isTrue(bodyDone)
        const pg = pgError(yield* Effect.flip(exit))
        assert.strictEqual(pg.constraint, "entry_balanced")
        assert.match(pg.message ?? "", /at least 2/)
        assert.strictEqual(stored, 0)
      }))

    it.effect("an entry with no postings is rejected at commit", () =>
      Effect.gen(function* () {
        const { bodyDone, exit, stored } = yield* tryRawEntry([])
        assert.isTrue(bodyDone)
        const pg = pgError(yield* Effect.flip(exit))
        assert.strictEqual(pg.constraint, "entry_balanced")
        assert.strictEqual(stored, 0)
      }))

    it.effect("a posting over 10^12 paise is refused, even in a balanced entry (D26)", () =>
      Effect.gen(function* () {
        const { exit, stored } = yield* tryRawEntry([1_000_000_000_001, -1_000_000_000_001])
        const pg = pgError(yield* Effect.flip(exit))
        assert.strictEqual(pg.constraint, "postings_amount_bound")
        assert.strictEqual(stored, 0)
      }))

    it.effect("a posting of exactly 10^12 paise commits", () =>
      Effect.gen(function* () {
        const { exit, stored } = yield* tryRawEntry([1_000_000_000_000, -1_000_000_000_000])
        assert.strictEqual(exit._tag, "Success")
        assert.strictEqual(stored, 1)
      }))

    it.effect("a balanced entry commits", () =>
      Effect.gen(function* () {
        const { exit, stored } = yield* tryRawEntry([10_000, -4_000, -6_000])
        assert.strictEqual(exit._tag, "Success")
        assert.strictEqual(stored, 1)
      }))

    it.effect("a posting added later to a balanced entry is rejected at commit", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const ledger = yield* makeLedger()
        const entry = yield* append(ledger.id, newEntry([posting("Expenses:Food", 500), posting("Assets:Bank:main", -500)]))
        const error = yield* sql
          .withTransaction(
            sql`INSERT INTO accounting.postings (entry_id, ledger_id, position, account, amount)
                VALUES (${entry.id}, ${ledger.id}, 2, 'Expenses:Food', 1)`,
          )
          .pipe(Effect.flip)
        assert.strictEqual(pgError(error).constraint, "entry_balanced")
      }))

    it.effect("Books refuses an unbalanced entry before it reaches the database", () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger()
        const error = yield* append(
          ledger.id,
          newEntry([posting("Expenses:Food", 500), posting("Assets:Bank:main", -400)]),
        ).pipe(Effect.flip)
        assert.strictEqual(error._tag, "Unbalanced")
        if (error._tag === "Unbalanced") assert.strictEqual(error.sum, 100)
        const books = yield* Books
        assert.deepStrictEqual(yield* books.list(ledger.id), [])
      }))
  })
})
