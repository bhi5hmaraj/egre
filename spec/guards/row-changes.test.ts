// D40: every change to a mutable table writes a row change, with the command
// that made it. The trigger does it, so raw SQL is recorded too.
import { accountingTestDatabase } from "@egre/accounting/testing"
import { CommandLog, Db, Invites, Members } from "@egre/db"
import { asCommand, PgTestServer } from "@egre/db/testing"
import { CommandId, Handle, RowChange } from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"
import { append, makeLedger, makeMember, rawCommand, rawId, spend } from "./fixtures.ts"

layer(PgTestServer.layer)("guard: row changes", (it) => {
  it.layer(accountingTestDatabase, { buildPerTest: true })((it) => {
    const changesOf = (table: string) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const rows = yield* sql`SELECT * FROM row_changes WHERE table_name = ${table} ORDER BY id`
        return rows as ReadonlyArray<Record<string, any>>
      })

    it.effect("the trigger records the command id set by withCommand", () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger()
        const db = yield* Db
        const sql = yield* SqlClient.SqlClient
        const commandId = CommandId.make(rawId())
        yield* db.withCommand(commandId)(
          Effect.gen(function* () {
            yield* rawCommand(commandId)
            yield* sql`
              INSERT INTO members (id, space_id, handle, display_name)
              VALUES (${rawId()}, ${ledger.spaceId}, 'asha', 'Asha')`
            yield* sql`UPDATE members SET display_name = 'Asha R' WHERE handle = 'asha'`
          }),
        )
        const changes = yield* changesOf("members")
        assert.deepStrictEqual(
          changes.map((c) => [c.op, c.commandId]),
          [
            ["INSERT", commandId],
            ["UPDATE", commandId],
          ],
        )
        const update = changes[1]!
        assert.strictEqual(update.oldRow.display_name, "Asha")
        assert.strictEqual(update.newRow.display_name, "Asha R")
        assert.strictEqual(update.spaceId, ledger.spaceId)
        assert.strictEqual(update.dbUser, "egre_app")
      }))

    it.effect("CommandLog.rowChanges reads them back for a command", () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger()
        const db = yield* Db
        const members = yield* Members
        const log = yield* CommandLog
        const commandId = CommandId.make(rawId())
        const member = yield* db.withCommand(commandId)(
          Effect.andThen(
            rawCommand(commandId),
            members.create({ spaceId: ledger.spaceId, handle: Handle.make("dev"), displayName: "Dev", email: null }),
          ),
        )
        const changes = yield* log.rowChanges(commandId)
        assert.strictEqual(changes.length, 1)
        assert.instanceOf(changes[0], RowChange)
        assert.strictEqual(changes[0]!.rowId, member.id)
        assert.strictEqual(changes[0]!.tableName, "members")
        assert.strictEqual(changes[0]!.op, "INSERT")
        const inSpace = yield* log.rowChangesForSpace(ledger.spaceId)
        assert.deepStrictEqual(
          inSpace.map((c) => c.tableName),
          ["spaces", "accounting.ledgers", "members"],
        )
      }))

    it.effect("a change outside a command is recorded with no command id", () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger()
        const sql = yield* SqlClient.SqlClient
        yield* sql`
          INSERT INTO members (id, space_id, handle, display_name)
          VALUES (${rawId()}, ${ledger.spaceId}, 'meera', 'Meera')`
        yield* sql`DELETE FROM members WHERE handle = 'meera'`
        const changes = yield* changesOf("members")
        assert.deepStrictEqual(
          changes.map((c) => [c.op, c.commandId, c.dbUser]),
          [
            ["INSERT", null, "egre_app"],
            ["DELETE", null, "egre_app"],
          ],
        )
        assert.strictEqual(changes[1]!.newRow, null)
        assert.strictEqual(changes[1]!.oldRow.handle, "meera")
      }))

    it.effect("spaces, ledgers, members, invites and drafts are all audited, under their space", () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger()
        const member = yield* makeMember(ledger.spaceId, "asha")
        const entry = yield* append(ledger.id, spend(100))
        yield* asCommand(
          Effect.gen(function* () {
            const invites = yield* Invites
            yield* invites.create({ spaceId: ledger.spaceId, kind: "member", memberId: member.id })
            const sql = yield* SqlClient.SqlClient
            const draft = rawId()
            yield* sql`
              INSERT INTO accounting.drafts (id, ledger_id, submitted_by, payload)
              VALUES (${draft}, ${ledger.id}, '{"_tag":"system","job":"test"}', '{}')`
            yield* sql`
              UPDATE accounting.drafts SET status = 'approved', decided_at = now(), entry_id = ${entry.id}, version = 2
              WHERE id = ${draft}`
          }),
          { spaceId: ledger.spaceId },
        ).pipe(Effect.orDie)
        const sql = yield* SqlClient.SqlClient
        const rows = yield* sql<{ tableName: string; op: string }>`
          SELECT table_name, op FROM row_changes WHERE space_id = ${ledger.spaceId} ORDER BY id`
        assert.deepStrictEqual(
          rows.map((r) => `${r.tableName} ${r.op}`),
          [
            "spaces INSERT",
            "accounting.ledgers INSERT",
            "members INSERT",
            "invites INSERT",
            "accounting.drafts INSERT",
            "accounting.drafts UPDATE",
          ],
        )
      }))

    it.effect("secrets and counters stay out of the row JSON", () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger()
        const member = yield* makeMember(ledger.spaceId, "asha")
        yield* asCommand(
          Effect.gen(function* () {
            const invites = yield* Invites
            yield* invites.create({ spaceId: ledger.spaceId, kind: "member", memberId: member.id })
          }),
        ).pipe(Effect.orDie)
        const invites = yield* changesOf("invites")
        assert.strictEqual(invites.length, 1)
        assert.notProperty(invites[0]!.newRow, "token_hash")
        assert.property(invites[0]!.newRow, "expires_at")
        // Taking an entry number changes only ledgers.next_seq: no row change.
        yield* append(ledger.id, spend(100))
        yield* append(ledger.id, spend(200))
        const ledgers = yield* changesOf("accounting.ledgers")
        assert.deepStrictEqual(
          ledgers.map((c) => c.op),
          ["INSERT"],
        )
        assert.notProperty(ledgers[0]!.newRow, "next_seq")
      }))
  })
})
