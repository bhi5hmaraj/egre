// D3, D41, D43, invariants 2 and 6: entries, postings, the command log, row
// changes and shared snapshots only grow. The app's role has no UPDATE,
// DELETE or TRUNCATE on them, and a trigger refuses even the owner.
import { accountingTestDatabase } from "@egre/accounting/testing"
import { PgTestServer, TestDatabase } from "@egre/db/testing"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"
import { append, makeLedger, pgError, spend } from "./fixtures.ts"

const insertOnly = ["accounting.entries", "accounting.postings", "command_log", "row_changes", "accounting.snapshots"] as const

layer(PgTestServer.layer)("guard: insert-only tables", (it) => {
  it.layer(accountingTestDatabase, { buildPerTest: true })((it) => {
    // One ledger with one entry, so that every insert-only table has rows.
    const seed = Effect.gen(function* () {
      const ledger = yield* makeLedger()
      yield* append(ledger.id, spend(10_000))
      const sql = yield* SqlClient.SqlClient
      const db = yield* TestDatabase
      yield* db
        .asOwner(
          (owner) => owner`
            INSERT INTO accounting.snapshots (id, ledger_id, kind, viewer, last_seq, data)
            VALUES ('00000000-0000-7000-8000-0000000000c1', ${ledger.id}, 'statement', 'full', 1, '{}')`,
        )
        .pipe(Effect.orDie)
      for (const table of insertOnly) {
        const rows = yield* sql<{ n: number }>`SELECT count(*)::int AS n FROM ${sql(table)}`
        assert.isAbove(rows[0]!.n, 0, `${table} has rows`)
      }
    })

    for (const table of insertOnly) {
      it.effect(`egre_app cannot UPDATE ${table}`, () =>
        Effect.gen(function* () {
          yield* seed
          const sql = yield* SqlClient.SqlClient
          const column = table === "accounting.postings" ? "amount" : table === "row_changes" ? "op" : "id"
          const error = yield* sql`UPDATE ${sql(table)} SET ${sql(column)} = ${sql(column)}`.pipe(Effect.flip)
          const pg = pgError(error)
          assert.strictEqual(pg.reason, "AuthorizationError")
          assert.strictEqual(pg.code, "42501")
          assert.match(pg.message ?? "", /permission denied/)
        }))

      it.effect(`egre_app cannot DELETE from ${table}`, () =>
        Effect.gen(function* () {
          yield* seed
          const sql = yield* SqlClient.SqlClient
          const error = yield* sql`DELETE FROM ${sql(table)}`.pipe(Effect.flip)
          assert.strictEqual(pgError(error).code, "42501")
        }))

      it.effect(`egre_app cannot TRUNCATE ${table}`, () =>
        Effect.gen(function* () {
          yield* seed
          const sql = yield* SqlClient.SqlClient
          const error = yield* sql`TRUNCATE ${sql(table)} CASCADE`.pipe(Effect.flip)
          assert.strictEqual(pgError(error).code, "42501")
        }))

      it.effect(`even the owner cannot UPDATE or DELETE ${table} while the trigger is on`, () =>
        Effect.gen(function* () {
          yield* seed
          const db = yield* TestDatabase
          const column = table === "accounting.postings" ? "amount" : table === "row_changes" ? "op" : "id"
          for (const statement of ["UPDATE", "DELETE"] as const) {
            const error = yield* db
              .asOwner((owner) =>
                statement === "UPDATE"
                  ? owner`UPDATE ${owner(table)} SET ${owner(column)} = ${owner(column)}`
                  : owner`DELETE FROM ${owner(table)}`,
              )
              .pipe(Effect.flip)
            const pg = pgError(error)
            assert.strictEqual(pg.code, "42501")
            assert.match(pg.message ?? "", /insert-only/)
          }
        }))
    }

    it.effect("egre_app cannot write row_changes itself: only the trigger does", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const error = yield* sql`
          INSERT INTO row_changes (table_name, row_id, op) VALUES ('members', 'x', 'INSERT')`.pipe(Effect.flip)
        assert.strictEqual(pgError(error).code, "42501")
      }))

    it.effect("egre_app cannot change a member's handle, a space's org or a ledger's space", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const ledger = yield* makeLedger()
        const handle = yield* sql`UPDATE members SET handle = 'x'`.pipe(Effect.flip)
        assert.strictEqual(pgError(handle).code, "42501")
        const org = yield* sql`UPDATE spaces SET org_id = ${ledger.id}`.pipe(Effect.flip)
        assert.strictEqual(pgError(org).code, "42501")
        const id = yield* sql`UPDATE accounting.ledgers SET space_id = ${ledger.spaceId}`.pipe(Effect.flip)
        assert.strictEqual(pgError(id).code, "42501")
      }))
  })
})
