// D31: permission tuples go through the outbox, so OpenFGA ends up matching
// the database. The drain sends rows strictly in id order and stops at the
// first row OpenFGA refuses. A UserId of 254 "é" passes the brand (507 code
// points at most) but is 513 bytes as `user:<id>`, over OpenFGA's 512-byte
// limit, so OpenFGA answers 400 every time. One role.grant from any owner
// (and any signed-in user can own an event) then blocks every later row, for
// every ledger: dispatch still reports success, but the tuples never arrive.
//
// Fixed at both ends (lead's decision 1): the brand counts UTF-8 bytes, so
// that grant is now InvalidInput; and a row OpenFGA refuses is marked failed
// and skipped. With the brand fixed no command can queue such a row, so the
// second test queues the same tuple inside a logged command, as a row from
// before the fix, or any other row OpenFGA refuses, would be.
import { AccountingObj } from "@egre/accounting"
import { defaultModules, modules } from "@egre/api"
import { Authz, TupleKey } from "@egre/authz"
import { AuthzOutbox, Dispatcher } from "@egre/commands"
import { commandsTestLayer, commandsTestServers } from "@egre/commands/testing"
import { asCommand } from "@egre/db/testing"
import { UserId } from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { Effect, Exit, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { asha, createRetreat, meera, unsentOutboxRows } from "../commands/fixtures.ts"

const longId = "é".repeat(254)

layer(commandsTestServers)("regression: one refused outbox row blocks every later one", (it) => {
  it.layer(commandsTestLayer(modules, { defaultModules }), { buildPerTest: true })((it) => {
    it.effect("a UserId too long for OpenFGA in bytes is refused at the boundary", () =>
      Effect.gen(function* () {
        assert.isTrue(Exit.isFailure(Schema.decodeUnknownExit(UserId)(longId)), "the brand accepts 513 bytes as user:<id>")
        const { space } = yield* createRetreat()
        const grant = yield* (yield* Dispatcher)
          .dispatch("role.grant", { spaceId: space.id, userId: longId, role: "participant" }, asha)
          .pipe(Effect.flip)
        assert.strictEqual((grant as { _tag?: string })._tag, "InvalidInput")
        assert.strictEqual(yield* unsentOutboxRows, 0)
      }))

    it.effect("a row OpenFGA refuses does not stop another person's new event from working", () =>
      Effect.gen(function* () {
        const { space } = yield* createRetreat()
        const outbox = yield* AuthzOutbox
        // The tuple the over-long grant queued before the brand was fixed.
        yield* asCommand(
          outbox.enqueue({
            writes: [new TupleKey({ user: `user:${longId}`, relation: "participant", object: `space:${space.id}` })],
          }),
          { name: "role.grant", spaceId: space.id, actor: asha, effects: ["admin"] },
        )

        // Meera, who has nothing to do with Asha's event, creates her own.
        const mine = yield* createRetreat(meera, "meeras-trip")
        const authz = yield* Authz
        const owner = yield* authz.check(meera.userId, "owner", AccountingObj.ledger(mine.ledger.id))
        const drain = yield* outbox.drain.pipe(Effect.exit)
        console.log("unsent rows:", yield* unsentOutboxRows, "drain:", String(drain).slice(0, 400))
        // D31: the database says Meera owns her event, so OpenFGA must too.
        assert.isTrue(owner, "Meera's space.create tuples never reached OpenFGA")
        assert.strictEqual(yield* unsentOutboxRows, 0)
        // The refused row is kept, marked failed, with OpenFGA's answer.
        const failed = yield* (yield* SqlClient.SqlClient)<{ error: { status: number } }>`
          SELECT error FROM authz_outbox WHERE failed_at IS NOT NULL`
        assert.deepStrictEqual(failed.map((r) => r.error.status), [400])
      }))
  })
})
