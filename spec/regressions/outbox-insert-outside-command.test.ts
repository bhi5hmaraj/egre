// D36: "No code writes to the database outside a command." 0002_outbox.sql:
// "Filled from the running command, so no tuple is queued outside a command."
// The column only has a default; egre_app may set command_id itself, and the
// deferred FK only needs some command_log row to exist. So egre_app can queue
// any tuple outside a command, filed under an old command, and the drain
// sends it. Entries and row_changes have egre_check_command (same
// transaction, succeeded, right effects); authz_outbox has nothing like it.
import { AccountingObj } from "@egre/accounting"
import { defaultModules, modules } from "@egre/api"
import { Authz } from "@egre/authz"
import { AuthzOutbox } from "@egre/commands"
import { commandsTestLayer, commandsTestServers } from "@egre/commands/testing"
import { assert, layer } from "@effect/vitest"
import { Effect, Exit } from "effect"
import { SqlClient } from "effect/sql"
import { createRetreat, stranger } from "../commands/fixtures.ts"

layer(commandsTestServers)("regression: outbox rows only come from a running command", (it) => {
  it.layer(commandsTestLayer(modules, { defaultModules }), { buildPerTest: true })((it) => {
    it.effect("egre_app cannot queue a tuple outside a command under an earlier command's id", () =>
      Effect.gen(function* () {
        const { ledger } = yield* createRetreat()
        const sql = yield* SqlClient.SqlClient
        const [old] = yield* sql<{ id: string }>`SELECT id::text AS id FROM command_log LIMIT 1`
        const tuple = [{ user: `user:${stranger.userId}`, relation: "owner", object: `ledger:${ledger.id}` }]
        // No Db.withCommand, no new command_log row: a plain statement as egre_app.
        const insert = yield* sql`
          INSERT INTO authz_outbox (command_id, writes)
          VALUES (${old!.id}::uuid, ${JSON.stringify(tuple)}::jsonb)`.pipe(Effect.exit)
        yield* (yield* AuthzOutbox).drain
        const owner = yield* (yield* Authz).check(stranger.userId, "owner", AccountingObj.ledger(ledger.id))
        console.log("insert:", String(insert), "stranger is owner:", owner)
        assert.isTrue(Exit.isFailure(insert), "egre_app queued a tuple outside any command")
        assert.isFalse(owner)
      }))
  })
})
