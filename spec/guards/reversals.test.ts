// D3, D40, invariant 2: a correction is a reversal with a reason. An entry is
// reversed at most once, by an entry of its own ledger.
import { Books, NewEntry, ReversalInput } from "@egre/accounting"
import { accountingTestDatabase } from "@egre/accounting/testing"
import { asCommand, PgTestServer } from "@egre/db/testing"
import { CalendarDate, type EntryId, type LedgerId } from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"
import { append, makeLedger, newEntry, pgError, posting, rawCommand, rawEntry, rawId, spend } from "./fixtures.ts"

const reversal = (reason: string) =>
  new ReversalInput({ date: CalendarDate.make("2026-01-11"), reason, source: "manual", sourceRef: null })

const reverse = (ledgerId: LedgerId, entryId: EntryId, reason = "Wrong amount") =>
  asCommand(
    Effect.gen(function* () {
      const books = yield* Books
      return yield* books.reverse(ledgerId, entryId, reversal(reason))
    }),
    { name: "entry.reverse", module: "accounting" },
  )

// The postings of spend(100), negated.
const unspend = { amounts: [-100, 100], accounts: ["Expenses:Accommodation", "Assets:Bank:main"] }

// Inserts a raw reversal of `reversesId` as egre_app, in its own transaction.
// By default its postings negate spend(100).
const rawReversal = (
  ledgerId: LedgerId,
  seq: number,
  reversesId: string,
  reason: string | null,
  postings: { readonly amounts: ReadonlyArray<number>; readonly accounts: ReadonlyArray<string> } = unspend,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* rawCommand(rawId())
        yield* rawEntry({ id: rawId(), ledgerId, seq, ...postings, kind: "reversal", reversesId, reason })
      }),
    )
  })

layer(PgTestServer.layer)("guard: reversals", (it) => {
  it.layer(accountingTestDatabase, { buildPerTest: true })((it) => {
    it.effect("the database refuses a reversal without a reason", () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger()
        const entry = yield* append(ledger.id, spend(100))
        const error = yield* rawReversal(ledger.id, 2, entry.id, null).pipe(Effect.flip)
        const pg = pgError(error)
        assert.strictEqual(pg.code, "23514")
        assert.strictEqual(pg.constraint, "entries_reversal_has_reason")
        const blank = yield* rawReversal(ledger.id, 2, entry.id, "   ").pipe(Effect.flip)
        assert.strictEqual(pgError(blank).code, "23514")
      }))

    it.effect("the database refuses a second reversal of one entry", () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger()
        const entry = yield* append(ledger.id, spend(100))
        yield* rawReversal(ledger.id, 2, entry.id, "Typo")
        const error = yield* rawReversal(ledger.id, 3, entry.id, "Typo again").pipe(Effect.flip)
        const pg = pgError(error)
        assert.strictEqual(pg.reason, "UniqueViolation")
        assert.strictEqual(pg.constraint, "entries_reversed_once")
      }))

    it.effect("the database refuses a reversal of an entry in another ledger", () =>
      Effect.gen(function* () {
        const a = yield* makeLedger("a")
        const b = yield* makeLedger("b")
        const entry = yield* append(a.id, spend(100))
        const error = yield* rawReversal(b.id, 1, entry.id, "Wrong ledger").pipe(Effect.flip)
        const pg = pgError(error)
        assert.strictEqual(pg.code, "23503")
        assert.strictEqual(pg.constraint, "entries_reverses_fk")
      }))

    it.effect("the database refuses a reversal link on an entry that is not a reversal", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const ledger = yield* makeLedger()
        const entry = yield* append(ledger.id, spend(100))
        const error = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* rawCommand(rawId())
              yield* rawEntry({
                id: rawId(),
                ledgerId: ledger.id,
                seq: 2,
                amounts: [-100, 100],
                kind: "spend",
                reversesId: entry.id,
                reason: "x",
              })
            }),
          )
          .pipe(Effect.flip)
        assert.strictEqual(pgError(error).constraint, "entries_reversal_kind")
      }))

    it.effect("the database refuses, at commit, a reversal that is not its target negated", () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger()
        const entry = yield* append(ledger.id, spend(100))
        for (
          const postings of [
            { amounts: [-1, 1], accounts: unspend.accounts },
            { amounts: [-100, 100], accounts: ["Expenses:Food", "Assets:Bank:main"] },
            { amounts: [100, -100], accounts: ["Assets:Bank:main", "Expenses:Accommodation"] },
            { amounts: [-100, 100, -5, 5], accounts: [...unspend.accounts, "Expenses:Food", "Assets:Bank:main"] },
            { amounts: [-50, -50, 100], accounts: ["Expenses:Accommodation", "Expenses:Accommodation", "Assets:Bank:main"] },
          ]
        ) {
          const pg = pgError(yield* rawReversal(ledger.id, 2, entry.id, "Typo", postings).pipe(Effect.flip))
          assert.strictEqual(pg.code, "23514")
          assert.strictEqual(pg.constraint, "entries_reversal_negates")
        }
        // The exact negation commits.
        yield* rawReversal(ledger.id, 2, entry.id, "Typo")
      }))

    it.effect("Books.reverse negates the postings, records the reason and links the entry", () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger()
        const entry = yield* append(ledger.id, spend(4_500))
        const reversed = yield* reverse(ledger.id, entry.id, "Boat hire was 5000")
        assert.strictEqual(reversed.seq, 2)
        assert.strictEqual(reversed.kind, "reversal")
        assert.strictEqual(reversed.reversesId, entry.id)
        assert.strictEqual(reversed.reason, "Boat hire was 5000")
        assert.deepStrictEqual(
          reversed.postings.map((p) => [p.account, p.amount]),
          entry.postings.map((p) => [p.account, -p.amount]),
        )
        const books = yield* Books
        const balances = yield* books.accountBalances(ledger.id)
        assert.isTrue(balances.every((b) => b.amount === 0))
      }))

    it.effect("Books.append refuses a reversal that is not its target negated, with its payee and memo", () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger()
        const target = yield* append(ledger.id, spend(10_000))
        const asReversal = { kind: "reversal", reversesId: target.id, reason: "Typo" } as const
        const negated = [posting("Expenses:Accommodation", -10_000), posting("Assets:Bank:main", 10_000)]
        for (const fake of [
          newEntry([posting("Expenses:Accommodation", -1), posting("Assets:Bank:main", 1)], asReversal),
          newEntry([posting("Expenses:Food", -10_000), posting("Assets:Bank:main", 10_000)], asReversal),
          newEntry([negated[1]!, negated[0]!], asReversal),
          new NewEntry({ ...newEntry(negated, asReversal), payee: "Someone else" }),
        ]) {
          const error = yield* append(ledger.id, fake).pipe(Effect.flip)
          assert.strictEqual(error._tag, "InvalidEntry")
        }
        // The exact negation, with the target's payee and memo, is a reversal.
        const real = yield* append(ledger.id, newEntry(negated, asReversal))
        assert.strictEqual(real.reversesId, target.id)
        const books = yield* Books
        assert.isTrue((yield* books.accountBalances(ledger.id)).every((b) => b.amount === 0))
      }))

    it.effect("Books.reverse keeps the payee and memo of the entry it reverses", () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger()
        const entry = yield* append(ledger.id, new NewEntry({ ...spend(100), memo: "Two nights" }))
        const reversed = yield* reverse(ledger.id, entry.id, "Booked twice")
        assert.strictEqual(reversed.payee, entry.payee)
        assert.strictEqual(reversed.memo, "Two nights")
        assert.strictEqual(reversed.reason, "Booked twice")
      }))

    it.effect("Books.reverse twice fails with Conflict and leaves one reversal", () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger()
        const entry = yield* append(ledger.id, spend(100))
        yield* reverse(ledger.id, entry.id)
        const error = yield* reverse(ledger.id, entry.id).pipe(Effect.flip)
        assert.strictEqual(error._tag, "Conflict")
        const books = yield* Books
        const all = yield* books.list(ledger.id)
        assert.deepStrictEqual(
          all.map((e) => [e.seq, e.kind]),
          [
            [1, "spend"],
            [2, "reversal"],
          ],
        )
      }))

    it.effect("Books.reverse of a missing entry fails with NotFound", () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger()
        const error = yield* reverse(ledger.id, rawId() as EntryId).pipe(Effect.flip)
        assert.strictEqual(error._tag, "NotFound")
      }))
  })
})
