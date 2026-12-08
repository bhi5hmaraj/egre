// Round trips through the database services, against the real schema.
import { Books, EntryKind, Ledger, Ledgers, ReversalInput } from "@egre/accounting"
import { accountingTestDatabase } from "@egre/accounting/testing"
import { CommandLog, Db, hashInviteToken, Invites, Members, Spaces } from "@egre/db"
import { asCommand, PgTestServer } from "@egre/db/testing"
import {
  AgentActor,
  CalendarDate,
  CommandId,
  CommandLogRecord,
  Email,
  Handle,
  Member,
  Slug,
  Space,
  UserActor,
  UserId,
} from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { Effect, Option, Ref } from "effect"
import { SqlClient } from "effect/sql"
import { TestClock } from "effect/testing"
import {
  append,
  makeLedger,
  makeMember,
  makeSpace,
  newEntry,
  orgId,
  pgError,
  posting,
  rawCommand,
  rawId,
  spend,
} from "./fixtures.ts"

layer(PgTestServer.layer)("database services", (it) => {
  it.layer(accountingTestDatabase, { buildPerTest: true })((it) => {
    it.effect("Spaces: create, get, find by slug, rename, close", () =>
      Effect.gen(function* () {
        const spaces = yield* Spaces
        const created = yield* makeSpace("goa-2026")
        assert.instanceOf(created, Space)
        assert.strictEqual(created.status, "open")
        assert.deepStrictEqual(yield* spaces.get(created.id), created)
        assert.deepStrictEqual(yield* spaces.findBySlug(orgId, Slug.make("goa-2026")), created)
        const renamed = yield* asCommand(spaces.rename(created.id, "Goa retreat"))
        assert.strictEqual(renamed.name, "Goa retreat")
        const closed = yield* asCommand(spaces.setStatus(created.id, "closed"))
        assert.strictEqual(closed.status, "closed")
        const duplicate = yield* asCommand(
          spaces.create({ orgId, kind: "group", slug: Slug.make("goa-2026"), name: "Again" }),
        ).pipe(Effect.flip)
        assert.strictEqual(duplicate._tag, "Conflict")
        const missing = yield* spaces.get(rawId() as never).pipe(Effect.flip)
        assert.strictEqual(missing._tag, "NotFound")
      }))

    it.effect("Ledgers: one per space, get, find by space, close", () =>
      Effect.gen(function* () {
        const ledgers = yield* Ledgers
        const created = yield* makeLedger("goa-2026")
        assert.instanceOf(created, Ledger)
        assert.strictEqual(created.status, "open")
        assert.strictEqual(created.currency, "INR")
        assert.deepStrictEqual(yield* ledgers.get(created.id), created)
        assert.deepStrictEqual(yield* ledgers.findBySpace(created.spaceId), created)
        const closed = yield* asCommand(ledgers.setStatus(created.id, "closed"))
        assert.strictEqual(closed.status, "closed")
        const second = yield* asCommand(ledgers.create(created.spaceId)).pipe(Effect.flip)
        assert.strictEqual(second._tag, "Conflict")
        const missing = yield* ledgers.get(rawId() as never).pipe(Effect.flip)
        assert.strictEqual(missing._tag, "NotFound")
      }))

    it.effect("Members: create, list, update, link a user", () =>
      Effect.gen(function* () {
        const members = yield* Members
        const ledger = yield* makeLedger()
        const asha = yield* makeMember(ledger.spaceId, "asha")
        const dev = yield* makeMember(ledger.spaceId, "dev")
        assert.instanceOf(asha, Member)
        assert.strictEqual(asha.userId, null)
        assert.deepStrictEqual(
          (yield* members.list(ledger.spaceId)).map((m) => m.handle),
          ["asha", "dev"],
        )
        const taken = yield* asCommand(
          members.create({ spaceId: ledger.spaceId, handle: Handle.make("asha"), displayName: "Asha 2", email: null }),
        ).pipe(Effect.flip)
        assert.strictEqual(taken._tag, "Conflict")
        const updated = yield* asCommand(
          members.update(asha.id, { displayName: "Asha R", email: Email.make("asha@example.org") }),
        )
        assert.strictEqual(updated.displayName, "Asha R")
        assert.strictEqual(updated.email, "asha@example.org")
        const user = UserId.make("user-asha")
        const linked = yield* asCommand(members.linkUser(asha.id, user))
        assert.strictEqual(linked.userId, user)
        assert.deepStrictEqual(yield* members.findByUser(ledger.spaceId, user), linked)
        // One member per user in a space (D50).
        const twice = yield* asCommand(members.linkUser(dev.id, user)).pipe(Effect.flip)
        assert.strictEqual(twice._tag, "Conflict")
        const other = yield* asCommand(members.linkUser(asha.id, UserId.make("someone-else"))).pipe(Effect.flip)
        assert.strictEqual(other._tag, "Conflict")
      }))

    it.effect("the database refuses the reserved handle \"others\"", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const ledger = yield* makeLedger()
        const error = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* rawCommand(rawId())
              yield* sql`
                INSERT INTO members (id, space_id, handle, display_name)
                VALUES (${rawId()}, ${ledger.spaceId}, 'others', 'Everyone else')`
            }),
          )
          .pipe(Effect.flip)
        const pg = pgError(error)
        assert.strictEqual(pg.code, "23514")
        assert.strictEqual(pg.constraint, "members_handle_check")
      }))

    it.effect("Invites: the token is stored only as a hash and claims once", () =>
      Effect.gen(function* () {
        const invites = yield* Invites
        const members = yield* Members
        const sql = yield* SqlClient.SqlClient
        const ledger = yield* makeLedger()
        const ravi = yield* makeMember(ledger.spaceId, "ravi")
        const { invite, token } = yield* asCommand(
          invites.create({ spaceId: ledger.spaceId, kind: "member", memberId: ravi.id }),
        ).pipe(Effect.orDie)
        assert.match(token, /^[A-Za-z0-9_-]{22}$/)
        const stored = yield* sql<{ tokenHash: Uint8Array }>`SELECT token_hash FROM invites WHERE id = ${invite.id}`
        assert.deepStrictEqual(new Uint8Array(stored[0]!.tokenHash), hashInviteToken(token))
        assert.notInclude(JSON.stringify(stored), token)

        const found = yield* invites.findByTokenHash(hashInviteToken(token))
        assert.strictEqual(found.id, invite.id)
        const unknown = yield* invites.findByTokenHash(hashInviteToken("nope")).pipe(Effect.flip)
        assert.strictEqual(unknown.reason, "unknown")

        const user = UserId.make("user-ravi")
        const claimed = yield* asCommand(invites.claim(hashInviteToken(token), user))
        assert.strictEqual(claimed.claimedBy, user)
        assert.strictEqual(claimed.claimedMemberId, ravi.id)
        assert.strictEqual((yield* members.get(ravi.id)).userId, user)

        const again = yield* asCommand(invites.claim(hashInviteToken(token), UserId.make("user-x"))).pipe(Effect.flip)
        assert.strictEqual(again._tag, "InviteUnusable")
        if (again._tag === "InviteUnusable") assert.strictEqual(again.reason, "claimed")
        const revokeClaimed = yield* asCommand(invites.revoke(invite.id)).pipe(Effect.flip)
        assert.strictEqual(revokeClaimed._tag, "Conflict")
      }))

    it.effect("Invites: revoked and expired links cannot be used", () =>
      Effect.gen(function* () {
        const invites = yield* Invites
        const ledger = yield* makeLedger()
        const admin = yield* asCommand(
          invites.create({ spaceId: ledger.spaceId, kind: "admin", email: Email.make("meera@example.org") }),
        ).pipe(Effect.orDie)
        const revoked = yield* asCommand(invites.revoke(admin.invite.id))
        assert.isNotNull(revoked.revokedAt)
        const error = yield* invites.findByTokenHash(hashInviteToken(admin.token)).pipe(Effect.flip)
        assert.strictEqual(error.reason, "revoked")

        const open = yield* asCommand(invites.create({ spaceId: ledger.spaceId, kind: "open" })).pipe(Effect.orDie)
        // An open link is used by many people and is never marked claimed.
        yield* asCommand(invites.claim(hashInviteToken(open.token), UserId.make("a")))
        const second = yield* asCommand(invites.claim(hashInviteToken(open.token), UserId.make("b")))
        assert.strictEqual(second.claimedAt, null)
        // Seven days for an admin invite, 30 for the others (D48).
        yield* TestClock.adjust("31 days")
        const expired = yield* asCommand(invites.claim(hashInviteToken(open.token), UserId.make("c"))).pipe(
          Effect.flip,
        )
        assert.strictEqual(expired._tag, "InviteUnusable")
        if (expired._tag === "InviteUnusable") assert.strictEqual(expired.reason, "expired")
      }))

    it.effect("Invites: of two concurrent claims, one wins", () =>
      Effect.gen(function* () {
        const invites = yield* Invites
        const ledger = yield* makeLedger()
        const ravi = yield* makeMember(ledger.spaceId, "ravi")
        const { token } = yield* asCommand(
          invites.create({ spaceId: ledger.spaceId, kind: "member", memberId: ravi.id }),
        ).pipe(Effect.orDie)
        const results = yield* Effect.forEach(
          ["u1", "u2", "u3", "u4"],
          (u) => asCommand(invites.claim(hashInviteToken(token), UserId.make(u))).pipe(Effect.result),
          { concurrency: "unbounded" },
        )
        assert.strictEqual(results.filter((r) => r._tag === "Success").length, 1)
      }))

    it.effect("CommandLog: record, read back, and refuse a reused idempotency key", () =>
      Effect.gen(function* () {
        const log = yield* CommandLog
        const db = yield* Db
        const ledger = yield* makeLedger()
        const id = CommandId.make(rawId())
        const record = new CommandLogRecord({
          id,
          name: "member.add",
          module: null,
          spaceId: ledger.spaceId,
          ledgerId: ledger.id,
          actor: new AgentActor({ agentId: "claude", onBehalfOf: UserId.make("user-asha") }),
          roles: ["organizer", "treasurer"],
          input: { amount: 4500, payee: "Boat", nested: { someKey: 1 } },
          effects: ["draft"],
          status: "succeeded",
          result: { seq: 1 },
          error: null,
          selfApproved: true,
          requestId: "req-1",
          idempotencyKey: "key-1",
          traceId: "trace-1",
          startedAt: new Date("2026-01-10T10:00:00.000Z"),
          finishedAt: new Date("2026-01-10T10:00:00.250Z"),
        })
        yield* db.withCommand(id)(log.record(record))
        const read = yield* log.get(id)
        assert.deepStrictEqual(read, record)
        assert.deepStrictEqual(Option.getOrNull(yield* log.findByIdempotencyKey(record.actor, "key-1")), record)
        // The key belongs to its actor: the same agent for another person, or
        // that person themselves, finds nothing under it (D32).
        for (const other of [
          new AgentActor({ agentId: "claude", onBehalfOf: UserId.make("user-ravi") }),
          new UserActor({ userId: UserId.make("user-asha") }),
        ]) {
          assert.isTrue(Option.isNone(yield* log.findByIdempotencyKey(other, "key-1")))
        }
        assert.deepStrictEqual((yield* log.listForLedger(ledger.id)).map((r) => r.id).includes(id), true)

        const reused = yield* db
          .withCommand(CommandId.make(rawId()))(log.record(new CommandLogRecord({ ...record, id: CommandId.make(rawId()) })))
          .pipe(Effect.flip)
        assert.strictEqual(reused._tag, "IdempotencyConflict")
        // A failed command may log the same key.
        yield* log.record(
          new CommandLogRecord({ ...record, id: CommandId.make(rawId()), status: "failed", error: { _tag: "Forbidden" } }),
        )
      }))

    it.effect("Books: entries round trip with postings, members and balances", () =>
      Effect.gen(function* () {
        const books = yield* Books
        const ledger = yield* makeLedger()
        const asha = yield* makeMember(ledger.spaceId, "asha")
        const dev = yield* makeMember(ledger.spaceId, "dev")
        // ₹900 crore in paise: beyond 32 bits. (Was 900_000_000_000_00, which
        // is ₹90,000 crore, over the 10^12-paise bound on a posting.)
        const big = 900_000_000_000
        const first = yield* append(
          ledger.id,
          newEntry([
            posting("Expenses:Activities", 4_500),
            posting("Assets:Members:dev", -4_500, dev.id),
          ]),
        )
        const second = yield* append(
          ledger.id,
          newEntry(
            [
              posting("Assets:Members:asha", 2_250, asha.id),
              posting("Assets:Members:dev", 2_250, dev.id),
              posting("Income:CostRecovery", -4_500),
            ],
            { kind: "split" },
          ),
        )
        const third = yield* append(
          ledger.id,
          newEntry([posting("Expenses:Accommodation", big), posting("Assets:Custody:asha", -big, asha.id)]),
        )
        assert.deepStrictEqual(yield* books.get(ledger.id, first.id), first)
        assert.deepStrictEqual(yield* books.list(ledger.id), [first, second, third])
        assert.deepStrictEqual(yield* books.list(ledger.id, { afterSeq: 1, limit: 1 }), [second])
        assert.strictEqual((yield* books.get(ledger.id, third.id)).postings[0]!.amount, big)

        const accounts = yield* books.accountBalances(ledger.id)
        assert.deepStrictEqual(
          accounts.map((b) => [b.account, b.amount]),
          [
            ["Assets:Custody:asha", -big],
            ["Assets:Members:asha", 2_250],
            ["Assets:Members:dev", -2_250],
            ["Expenses:Accommodation", big],
            ["Expenses:Activities", 4_500],
            ["Income:CostRecovery", -4_500],
          ],
        )
        assert.strictEqual(
          accounts.reduce((s, b) => s + b.amount, 0),
          0,
        )
        const byMember = yield* books.memberBalances(ledger.id)
        const amountOf = (memberId: string) =>
          byMember.filter((b) => b.memberId === memberId).map((b) => [b.account, b.amount])
        assert.deepStrictEqual(amountOf(asha.id), [
          ["Assets:Custody:asha", -big],
          ["Assets:Members:asha", 2_250],
        ])
        assert.deepStrictEqual(amountOf(dev.id), [["Assets:Members:dev", -2_250]])
      }))

    it.effect("Books: stores an entry of every kind the domain names", () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger()
        // Reversals need an entry to reverse; spec/guards/reversals.test.ts has them.
        for (const kind of EntryKind.literals.filter((k) => k !== "reversal")) {
          const postings = [posting("Expenses:Food", 100), posting("Assets:Bank:main", -100)]
          const entry = yield* append(ledger.id, newEntry(postings, { kind }))
          assert.strictEqual(entry.kind, kind)
        }
      }))

    it.effect("Books: an entry records its command and self-approval", () =>
      Effect.gen(function* () {
        const books = yield* Books
        const log = yield* CommandLog
        const ledger = yield* makeLedger()
        const entry = yield* asCommand(books.append(ledger.id, spend(100), { selfApproved: true }), {
          name: "entry.record",
          ledgerId: ledger.id,
        })
        assert.isTrue(entry.selfApproved)
        const read = yield* books.get(ledger.id, entry.id)
        assert.strictEqual(read.commandId, entry.commandId)
        assert.isTrue(read.selfApproved)
        assert.strictEqual((yield* log.get(entry.commandId)).name, "entry.record")
      }))

    it.effect("Books: a write outside Db.withCommand is a defect", () =>
      Effect.gen(function* () {
        const books = yield* Books
        const ledger = yield* makeLedger()
        const exit = yield* books.append(ledger.id, spend(100)).pipe(Effect.exit)
        assert.strictEqual(exit._tag, "Failure")
        assert.match(String(exit), /inside Db.withCommand/)
      }))

    it.effect("Books: of two concurrent reversals of one entry, one wins", () =>
      Effect.gen(function* () {
        const books = yield* Books
        const ledger = yield* makeLedger()
        const entry = yield* append(ledger.id, spend(100))
        const input = new ReversalInput({
          date: CalendarDate.make("2026-01-12"),
          reason: "Duplicate",
          source: "manual",
          sourceRef: null,
        })
        const results = yield* Effect.forEach(
          [1, 2, 3],
          () => asCommand(books.reverse(ledger.id, entry.id, input)).pipe(Effect.result),
          { concurrency: "unbounded" },
        )
        assert.strictEqual(results.filter((r) => r._tag === "Success").length, 1)
        assert.deepStrictEqual(
          (yield* books.list(ledger.id)).map((e) => e.seq),
          [1, 2],
        )
      }))

    it.effect("Db.withCommand runs the whole transaction again after a serialization failure", () =>
      Effect.gen(function* () {
        const db = yield* Db
        const sql = yield* SqlClient.SqlClient
        const ledger = yield* makeLedger()
        const attempts = yield* Ref.make(0)
        const entry = yield* TestClock.withLive(
          asCommand(
            Effect.gen(function* () {
              const books = yield* Books
              const created = yield* books.append(ledger.id, spend(100))
              const n = yield* Ref.updateAndGet(attempts, (k) => k + 1)
              if (n < 3) {
                yield* sql`DO $$ BEGIN RAISE EXCEPTION 'simulated' USING ERRCODE = '40001'; END $$`.pipe(Effect.orDie)
              }
              return created
            }),
          ),
        )
        assert.strictEqual(yield* Ref.get(attempts), 3)
        // The failed attempts left nothing behind, not even a number.
        assert.strictEqual(entry.seq, 1)
        const other = yield* db.withCommand(CommandId.make(rawId()))(Effect.succeed(1))
        assert.strictEqual(other, 1)
      }))

    it.effect("Db.withCommand gives up after five retries", () =>
      Effect.gen(function* () {
        const db = yield* Db
        const sql = yield* SqlClient.SqlClient
        const attempts = yield* Ref.make(0)
        const exit = yield* TestClock.withLive(
          db.withCommand(CommandId.make(rawId()))(
            Effect.gen(function* () {
              yield* Ref.update(attempts, (k) => k + 1)
              yield* sql`DO $$ BEGIN RAISE EXCEPTION 'deadlock' USING ERRCODE = '40P01'; END $$`
            }),
          ),
        ).pipe(Effect.exit)
        assert.strictEqual(exit._tag, "Failure")
        assert.strictEqual(yield* Ref.get(attempts), 6)
      }))
  })
})
