// D36, D38, D40: each entry records the command that created it. Db.withCommand
// documents that nested calls join the outer transaction, but the inner call's
// set_config(..., true) is transaction-local, not savepoint-local. After the
// inner command returns, the outer command's later writes carry the inner
// command's id.
import { Books } from "@egre/accounting"
import { accountingTestDatabase } from "@egre/accounting/testing"
import { asCommand, PgTestServer } from "@egre/db/testing"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"
import { append, makeLedger, spend } from "../guards/fixtures.ts"

layer(PgTestServer.layer)("regression: nested Db.withCommand", (it) => {
  it.layer(accountingTestDatabase, { buildPerTest: true })((it) => {
    it.effect("after a nested command returns, the outer command's writes keep the outer command id", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const ledger = yield* makeLedger()
        const result = yield* asCommand(
          Effect.gen(function* () {
            const outerId = (yield* sql<{ id: string }>`SELECT egre_command_id()::text AS id`)[0]!.id
            const inner = yield* append(ledger.id, spend(100)) // a nested command
            const books = yield* Books
            const own = yield* books.append(ledger.id, spend(200)) // the outer command's own write
            const after = (yield* sql<{ id: string }>`SELECT egre_command_id()::text AS id`)[0]!.id
            return { outerId, innerId: inner.commandId as string, ownId: own.commandId as string, after }
          }),
          { name: "outer", spaceId: ledger.spaceId },
        )
        assert.notStrictEqual(result.innerId, result.outerId)
        assert.strictEqual(result.after, result.outerId, "egre.command_id after the nested command")
        assert.strictEqual(result.ownId, result.outerId, "the outer command's entry records the outer command")
      }))
  })
})
