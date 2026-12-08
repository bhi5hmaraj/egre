// D32: "a retried write returns the first result". The unique index
// command_log_idempotency_unique is on the key alone, so a key used by one
// actor in one ledger blocks every other actor in every ledger, and
// findByIdempotencyKey hands the first actor's record to anyone with the key.
import { accountingTestDatabase } from "@egre/accounting/testing"
import { CommandLog, Db } from "@egre/db"
import { PgTestServer } from "@egre/db/testing"
import { CommandId, CommandLogRecord, UserActor, UserId } from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { makeLedger, rawId } from "../guards/fixtures.ts"

layer(PgTestServer.layer)("regression: idempotency key scope", (it) => {
  it.layer(accountingTestDatabase, { buildPerTest: true })((it) => {
    it.effect("two people in two ledgers may use the same client key", () =>
      Effect.gen(function* () {
        const log = yield* CommandLog
        const db = yield* Db
        const a = yield* makeLedger("a")
        const b = yield* makeLedger("b")
        const record = (ledgerId: typeof a.id, user: string) =>
          new CommandLogRecord({
            id: CommandId.make(rawId()),
            name: "entry.record",
            module: "accounting",
            spaceId: null,
            ledgerId,
            actor: new UserActor({ userId: UserId.make(user) }),
            roles: [],
            input: { amount: 100 },
            effects: ["post"],
            status: "succeeded",
            result: null,
            error: null,
            selfApproved: false,
            requestId: null,
            idempotencyKey: "1",
            traceId: null,
            startedAt: new Date("2026-01-10T10:00:00.000Z"),
            finishedAt: new Date("2026-01-10T10:00:00.100Z"),
          })
        const alice = record(a.id, "alice")
        yield* db.withCommand(alice.id)(log.record(alice))
        const bob = record(b.id, "bob")
        const outcome = yield* db.withCommand(bob.id)(log.record(bob)).pipe(Effect.exit)
        assert.strictEqual(outcome._tag, "Success", "bob's write in ledger b is refused because alice used key 1 in ledger a")
      }))
  })
})
