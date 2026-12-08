// D3, D47, invariant 2: a posting is written with its entry, never later,
// and a posting on a member's account names that member. Postgres checks
// both, so a bug in the app cannot move money in history or credit one
// member's account to another.
import { Books } from "@egre/accounting"
import { accountingTestDatabase } from "@egre/accounting/testing"
import { PgTestServer } from "@egre/db/testing"
import type { LedgerId, MemberId } from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"
import { append, makeLedger, makeMember, newEntry, pgError, posting, rawCommand, rawId } from "./fixtures.ts"

layer(PgTestServer.layer)("guard: postings", (it) => {
  it.layer(accountingTestDatabase, { buildPerTest: true })((it) => {
    // One raw entry of two postings, in its own transaction, as egre_app.
    const rawPair = (ledgerId: LedgerId, first: readonly [string, MemberId | null], second: readonly [string, MemberId | null]) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const id = rawId()
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* rawCommand(rawId())
            yield* sql`
              INSERT INTO accounting.entries (id, ledger_id, date, kind, payee, source)
              VALUES (${id}, ${ledgerId}, '2026-01-10', 'settlement', 'Raw', 'manual')`
            yield* sql`
              INSERT INTO accounting.postings (entry_id, ledger_id, position, account, amount, member_id)
              VALUES (${id}, ${ledgerId}, 0, ${first[0]}, 300, ${first[1]}),
                     (${id}, ${ledgerId}, 1, ${second[0]}, -300, ${second[1]})`
          }),
        )
      })

    it.effect("a balanced pair added to a posted entry is refused at commit", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const ledger = yield* makeLedger()
        const entry = yield* append(ledger.id, newEntry([posting("Expenses:Food", 500), posting("Assets:Bank:main", -500)]))
        const error = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              // Even inside a command of its own.
              yield* rawCommand(rawId())
              yield* sql`
                INSERT INTO accounting.postings (entry_id, ledger_id, position, account, amount)
                VALUES (${entry.id}, ${ledger.id}, 2, 'Expenses:Food', 400), (${entry.id}, ${ledger.id}, 3, 'Assets:Bank:main', -400)`
            }),
          )
          .pipe(Effect.flip)
        const pg = pgError(error)
        assert.strictEqual(pg.code, "23514")
        assert.strictEqual(pg.constraint, "postings_with_entry")
        const books = yield* Books
        assert.strictEqual((yield* books.get(ledger.id, entry.id)).postings.length, 2)
      }))

    it.effect("egre_app cannot choose an entry's transaction", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const ledger = yield* makeLedger()
        const error = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* rawCommand(rawId())
              yield* sql`
                INSERT INTO accounting.entries (id, ledger_id, date, kind, payee, source, txid)
                VALUES (${rawId()}, ${ledger.id}, '2026-01-10', 'spend', 'Raw', 'manual', 1)`
            }),
          )
          .pipe(Effect.flip)
        assert.strictEqual(pgError(error).code, "42501")
      }))

    it.effect("a posting on a member's account names that member, and only such a posting names one", () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger()
        const asha = yield* makeMember(ledger.spaceId, "asha")
        const ravi = yield* makeMember(ledger.spaceId, "ravi")
        const refused = [
          rawPair(ledger.id, ["Assets:Members:asha", null], ["Assets:Members:ravi", ravi.id]),
          rawPair(ledger.id, ["Assets:Custody:asha", ravi.id], ["Assets:Members:ravi", ravi.id]),
          rawPair(ledger.id, ["Expenses:Food", asha.id], ["Assets:Members:asha", asha.id]),
          rawPair(ledger.id, ["Assets:Members:asha:extra", asha.id], ["Assets:Members:ravi", ravi.id]),
        ]
        for (const attempt of refused) {
          const pg = pgError(yield* Effect.flip(attempt))
          assert.strictEqual(pg.code, "23514")
          assert.strictEqual(pg.constraint, "postings_member_account")
        }
        yield* rawPair(ledger.id, ["Assets:Members:ravi", ravi.id], ["Assets:Custody:asha", asha.id])
      }))

    it.effect("a posting or a snapshot cannot name a member of another space (D74)", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const retreat = yield* makeLedger("retreat")
        const trek = yield* makeLedger("trek")
        const ashaHere = yield* makeMember(retreat.spaceId, "asha")
        // The same handle in another space: only the space tells them apart.
        const ashaThere = yield* makeMember(trek.spaceId, "asha")
        const pg = pgError(yield* Effect.flip(rawPair(retreat.id, ["Assets:Members:asha", ashaThere.id], ["Assets:Bank:main", null])))
        assert.strictEqual(pg.code, "23503")
        assert.strictEqual(pg.constraint, "postings_member_fk")
        const error = yield* append(
          retreat.id,
          newEntry([posting("Assets:Members:asha", 500, ashaThere.id), posting("Assets:Bank:main", -500)], {
            kind: "settlement",
          }),
        ).pipe(Effect.flip)
        assert.strictEqual(error._tag, "InvalidEntry")
        const books = yield* Books
        assert.deepStrictEqual(yield* books.list(retreat.id), [])
        // egre_app cannot claim another space for a posting; the ledger decides.
        const claimed = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* rawCommand(rawId())
              const id = rawId()
              yield* sql`
                INSERT INTO accounting.entries (id, ledger_id, date, kind, payee, source)
                VALUES (${id}, ${retreat.id}, '2026-01-10', 'settlement', 'Raw', 'manual')`
              yield* sql`
                INSERT INTO accounting.postings (entry_id, ledger_id, space_id, position, account, amount, member_id)
                VALUES (${id}, ${retreat.id}, ${trek.spaceId}, 0, 'Assets:Members:asha', 300, ${ashaThere.id})`
            }),
          )
          .pipe(Effect.flip)
        assert.strictEqual(pgError(claimed).code, "42501")
        const snapshot = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* rawCommand(rawId())
              yield* sql`
                INSERT INTO accounting.snapshots (id, ledger_id, kind, viewer, viewer_member_id, last_seq, data)
                VALUES (${rawId()}, ${retreat.id}, 'statement', 'member', ${ashaThere.id}, 0, '{}')`
            }),
          )
          .pipe(Effect.flip)
        assert.deepStrictEqual(
          { code: pgError(snapshot).code, constraint: pgError(snapshot).constraint },
          { code: "23503", constraint: "snapshots_viewer_fk" },
        )
        // The member of the ledger's own space is accepted.
        yield* rawPair(retreat.id, ["Assets:Members:asha", ashaHere.id], ["Assets:Bank:main", null])
      }))

    it.effect("Books refuses member accounts swapped between two members", () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger()
        const asha = yield* makeMember(ledger.spaceId, "asha")
        const ravi = yield* makeMember(ledger.spaceId, "ravi")
        const error = yield* append(
          ledger.id,
          newEntry([posting("Assets:Members:asha", 500, ravi.id), posting("Assets:Members:ravi", -500, asha.id)], {
            kind: "settlement",
          }),
        ).pipe(Effect.flip)
        assert.strictEqual(error._tag, "InvalidEntry")
        const books = yield* Books
        assert.deepStrictEqual(yield* books.list(ledger.id), [])
        assert.deepStrictEqual(yield* books.memberBalances(ledger.id), [])
      }))
  })
})
