// D41, D76: a module keeps its tables in a schema named after it, and each
// of them carries one of the core's guards. Either the audit trigger, which
// files every change in row_changes under its command, or the insert-only
// trigger, which refuses UPDATE and DELETE. A table with a command_id also
// checks at commit that its command was logged in the same transaction.
// A new module table that forgets to attach them fails here.
import { modules } from "@egre/api"
import { PgTestServer, TestDatabase } from "@egre/db/testing"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"

layer(PgTestServer.layer)("guard: module tables", (it) => {
  it.layer(TestDatabase.layer, { buildPerTest: true })((it) => {
    it.effect("every table in a module's schema has the audit or the insert-only trigger", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        assert.isAbove(modules.length, 0)
        for (const module of modules) {
          const tables = yield* sql<{ name: string; guards: ReadonlyArray<string>; hasCommandId: boolean }>`
            SELECT c.relname AS name,
                   coalesce(array_agg(p.proname::text ORDER BY p.proname) FILTER (WHERE p.proname IS NOT NULL), '{}') AS guards,
                   EXISTS (SELECT 1 FROM pg_attribute a
                           WHERE a.attrelid = c.oid AND a.attname = 'command_id' AND NOT a.attisdropped) AS has_command_id
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            LEFT JOIN pg_trigger t ON t.tgrelid = c.oid AND NOT t.tgisinternal
            LEFT JOIN pg_proc p ON p.oid = t.tgfoid
              AND p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('egre_row_change', 'egre_insert_only', 'egre_check_command')
            WHERE n.nspname = ${module.id} AND c.relkind IN ('r', 'p')
            GROUP BY c.oid, c.relname
            ORDER BY c.relname`
          assert.isAbove(tables.length, 0, `schema ${module.id} has tables`)
          for (const table of tables) {
            const name = `${module.id}.${table.name}`
            const audited = table.guards.includes("egre_row_change")
            const insertOnly = table.guards.includes("egre_insert_only")
            assert.isTrue(audited !== insertOnly, `${name} has exactly one of the audit and insert-only triggers`)
            if (table.hasCommandId) {
              assert.include(table.guards, "egre_check_command", `${name} checks its command`)
            }
          }
        }
      }))
  })
})
