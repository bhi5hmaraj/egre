// The permission outbox (D31): tuples are stored with their command, sent to
// OpenFGA after commit, and a drain converges however often it runs.
import { AccountingObj } from "@egre/accounting"
import { defaultModules, modules } from "@egre/api"
import { Authz, Obj, type TupleKey } from "@egre/authz"
import { AuthzOutbox, Dispatcher, roleGrant, roleRevoke } from "@egre/commands"
import { commandsTestLayer, commandsTestServers } from "@egre/commands/testing"
import { TestDatabase } from "@egre/db/testing"
import { assert, layer } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { addMember, asha, createRetreat, ravi, unsentOutboxRows } from "./fixtures.ts"

// Every tuple in the store, in one order.
const allTuples = Effect.gen(function* () {
  const authz = yield* Authz
  const tuples = yield* authz.read({})
  const key = (t: TupleKey) => `${t.user} ${t.relation} ${t.object}`
  return tuples.map(key).sort()
})

// What a crash after sending and before marking leaves behind: every row
// unsent. Only the owner role can do this; the app cannot unmark a row.
const forgetSent = Effect.gen(function* () {
  const db = yield* TestDatabase
  yield* db.asOwner((sql) => sql`UPDATE authz_outbox SET sent_at = NULL`).pipe(Effect.orDie)
})

layer(commandsTestServers)("authz outbox", (it) => {
  it.layer(commandsTestLayer(modules, { defaultModules }), { buildPerTest: true })((it) => {
    it.effect("the tuples of a command are in OpenFGA when dispatch returns", () =>
      Effect.gen(function* () {
        const { ledger, member } = yield* createRetreat()
        const authz = yield* Authz
        const object = AccountingObj.ledger(ledger.id)
        assert.isTrue(yield* authz.check(asha.userId, "owner", object))
        // Through her claimed member (D47).
        assert.isTrue(yield* authz.check(asha.userId, "participant", object))
        assert.isTrue(yield* authz.check(asha.userId, "user", Obj.member(member.id)))
        assert.strictEqual(yield* unsentOutboxRows, 0)
      }))

    it.effect("a drain run twice changes nothing", () =>
      Effect.gen(function* () {
        const { space } = yield* createRetreat()
        yield* addMember(space.id, "ravi")
        const outbox = yield* AuthzOutbox
        const before = yield* allTuples
        assert.strictEqual(yield* outbox.drain, 0)
        assert.strictEqual(yield* outbox.drain, 0)
        assert.deepStrictEqual(yield* allTuples, before)
      }))

    it.effect("rows sent but not marked are sent again, in order, to the same end state", () =>
      Effect.gen(function* () {
        const { space, ledger } = yield* createRetreat()
        const dispatcher = yield* Dispatcher
        const input = { spaceId: space.id, userId: ravi.userId, role: "admin" as const }
        yield* dispatcher.run(roleGrant, input, asha)
        yield* dispatcher.run(roleRevoke, input, asha)
        const authz = yield* Authz
        const expected = yield* allTuples
        assert.isFalse(yield* authz.check(ravi.userId, "organizer", AccountingObj.ledger(ledger.id)))

        const outbox = yield* AuthzOutbox
        yield* forgetSent
        // space.create, the ledger.open it ran nested (D76), role.grant and
        // role.revoke each queued one row.
        assert.strictEqual(yield* outbox.drain, 4)
        assert.deepStrictEqual(yield* allTuples, expected)
        // The revoke was sent after the grant, so Ravi is still not an admin.
        assert.isFalse(yield* authz.check(ravi.userId, "organizer", AccountingObj.ledger(ledger.id)))

        yield* forgetSent
        yield* Effect.all([outbox.drain, outbox.drain], { concurrency: 2 })
        assert.deepStrictEqual(yield* allTuples, expected)
        assert.strictEqual(yield* unsentOutboxRows, 0)
      }))

    it.effect("the background drain sends rows that no command drained", () =>
      Effect.gen(function* () {
        yield* createRetreat()
        const expected = yield* allTuples
        yield* forgetSent
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* Layer.build(AuthzOutbox.layerBackground)
            // Its first round starts at once; it does real I/O, so the test
            // clock does not hold it back.
            yield* unsentOutboxRows.pipe(Effect.repeat({ until: (n) => n === 0 }))
          }),
        )
        assert.deepStrictEqual(yield* allTuples, expected)
      }))
  })
})
