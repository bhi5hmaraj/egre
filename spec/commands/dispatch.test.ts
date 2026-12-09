// dispatch (D36): permission, the actor, the audit trail, atomic commits and
// idempotency, through Dispatcher.run and Dispatcher.dispatch against a real
// Postgres and a real OpenFGA.
import { entryList, entryRecord } from "@egre/accounting"
import { defaultModules, modules } from "@egre/api"
import {
  defineCommand,
  Dispatcher,
  inviteClaim,
  inviteCreate,
  memberAdd,
  memberList,
  roleGrant,
} from "@egre/commands"
import { commandsTestLayer, commandsTestServers } from "@egre/commands/testing"
import { CommandLog, Members } from "@egre/db"
import { CommandId, Email, Handle, SpaceId } from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { Effect, Schema } from "effect"
import {
  addMember,
  agentFor,
  asha,
  commandLogRows,
  count,
  createRetreat,
  frontedSpend,
  grant,
  meera,
  ravi,
  record,
  stranger,
  system,
} from "./fixtures.ts"

layer(commandsTestServers)("dispatch", (it) => {
  it.layer(commandsTestLayer(modules, { defaultModules }), { buildPerTest: true })((it) => {
    it.effect("a write logs one row with the actor, the roles held, the input and the result", () =>
      Effect.gen(function* () {
        const { space } = yield* createRetreat()
        const member = yield* addMember(space.id, "ravi")
        const rows = yield* commandLogRows("member.add")
        assert.strictEqual(rows.length, 1)
        const row = rows[0]!
        assert.strictEqual(row.status, "succeeded")
        assert.strictEqual(row.spaceId, space.id)
        assert.deepStrictEqual(row.actor, { _tag: "user", userId: "asha" })
        // Asha created the event and attended it (D50).
        assert.includeMembers(row.roles, ["owner", "participant"])
        assert.deepStrictEqual(row.input, { spaceId: space.id, handle: "ravi", displayName: "ravi", email: null })
        assert.strictEqual(row.result.id, member.id)
        assert.isNull(row.error)
      }))

    it.effect("a write logs the module that owns its command and the space it ran in (D74, D76)", () =>
      Effect.gen(function* () {
        const { space, ledger, member } = yield* createRetreat()
        const ravi = yield* addMember(space.id, "ravi")
        yield* record(ledger.id, frontedSpend(ravi, 500))
        const rows = yield* commandLogRows()
        const byName = (name: string) => rows.find((r) => r.name === name)!
        for (const name of ["space.create", "member.add"]) {
          assert.isNull(byName(name).module, name)
          assert.strictEqual(byName(name).spaceId, member.spaceId, name)
        }
        assert.strictEqual(byName("ledger.open").module, "accounting")
        assert.strictEqual(byName("entry.record").module, "accounting")
        assert.strictEqual(byName("entry.record").spaceId, member.spaceId)
        // The row names the space; the ledger is in the input.
        assert.strictEqual(byName("entry.record").input.ledgerId, ledger.id)
      }))

    it.effect("an agent's write records the agent and the person it acts for (D38)", () =>
      Effect.gen(function* () {
        const { space } = yield* createRetreat()
        const dispatcher = yield* Dispatcher
        // member.add is a draft command, which an agent may run (D39).
        yield* dispatcher.run(
          memberAdd,
          { spaceId: space.id, handle: Handle.make("ravi"), displayName: "Ravi", email: null },
          agentFor("asha"),
        )
        const [row] = yield* commandLogRows("member.add")
        assert.deepStrictEqual(row!.actor, { _tag: "agent", agentId: "claude", onBehalfOf: "asha" })
        assert.includeMembers(row!.roles, ["owner"])
      }))

    it.effect("reads are not logged", () =>
      Effect.gen(function* () {
        const { space } = yield* createRetreat()
        const before = yield* count("command_log")
        const dispatcher = yield* Dispatcher
        const members = yield* dispatcher.run(memberList, { spaceId: space.id }, asha)
        assert.deepStrictEqual(members.map((m) => m.handle), ["asha"])
        assert.strictEqual(yield* count("command_log"), before)
      }))

    it.effect("row changes and entries carry the command id of the log row", () =>
      Effect.gen(function* () {
        const { space, ledger, member } = yield* createRetreat()
        const added = yield* addMember(space.id, "ravi")
        const log = yield* CommandLog
        const [addRow] = yield* commandLogRows("member.add")
        const changes = yield* log.rowChanges(CommandId.make(addRow!.id))
        assert.deepStrictEqual(
          changes.map((c) => [c.tableName, c.op, c.rowId]),
          [["members", "INSERT", added.id]],
        )
        const entry = yield* record(ledger.id, frontedSpend(member, 1200))
        const [recordRow] = yield* commandLogRows("entry.record")
        assert.strictEqual(entry.commandId, recordRow!.id)
      }))

    it.effect("a participant is refused an admin command and a post command, and nothing changes", () =>
      Effect.gen(function* () {
        const { space, ledger, member } = yield* createRetreat()
        yield* grant(space.id, ravi, "participant")
        const dispatcher = yield* Dispatcher
        const toAdmin = yield* dispatcher
          .run(roleGrant, { spaceId: space.id, userId: ravi.userId, role: "admin" }, ravi)
          .pipe(Effect.flip)
        assert.strictEqual(toAdmin._tag, "Forbidden")
        const toPost = yield* record(ledger.id, frontedSpend(member, 500), ravi).pipe(Effect.flip)
        assert.strictEqual(toPost._tag, "Forbidden")
        assert.strictEqual(yield* count("accounting.entries"), 0)
        // Ravi is still not an admin: an admin could post.
        const stillRefused = yield* record(ledger.id, frontedSpend(member, 500), ravi).pipe(Effect.flip)
        assert.strictEqual(stillRefused._tag, "Forbidden")
      }))

    it.effect("a stranger is refused a read", () =>
      Effect.gen(function* () {
        const { ledger } = yield* createRetreat()
        const dispatcher = yield* Dispatcher
        const error = yield* dispatcher.run(entryList, { ledgerId: ledger.id }, stranger).pipe(Effect.flip)
        assert.strictEqual(error._tag, "Forbidden")
      }))

    it.effect("an agent may not post, even for an admin (D39)", () =>
      Effect.gen(function* () {
        const { ledger, member } = yield* createRetreat()
        const error = yield* record(ledger.id, frontedSpend(member, 500), agentFor("asha")).pipe(Effect.flip)
        assert.strictEqual(error._tag, "Forbidden")
        assert.strictEqual(yield* count("accounting.entries"), 0)
        // The attempt is audited.
        const rows = yield* commandLogRows("entry.record")
        assert.deepStrictEqual(
          rows.map((r) => [r.status, r.actor._tag, r.error._tag]),
          [["failed", "agent", "Forbidden"]],
        )
      }))

    it.effect("a system job skips the permission check and is logged as itself", () =>
      Effect.gen(function* () {
        const { space } = yield* createRetreat()
        yield* addMember(space.id, "ravi", system)
        const [row] = yield* commandLogRows("member.add")
        assert.deepStrictEqual(row!.actor, { _tag: "system", job: "test" })
        assert.deepStrictEqual(row!.roles, [])
      }))

    it.effect("a command that needs a person refuses a system job", () =>
      Effect.gen(function* () {
        const dispatcher = yield* Dispatcher
        const error = yield* dispatcher.dispatch("invite.claim", { token: "x" }, system).pipe(Effect.flip)
        assert.strictEqual((error as { _tag: string })._tag, "Unauthenticated")
      }))

    it.effect("a failure rolls back everything the command wrote, and logs a failed row", () =>
      Effect.gen(function* () {
        const { space } = yield* createRetreat()
        const dispatcher = yield* Dispatcher
        const first = yield* addMember(space.id, "ravi")
        const second = yield* addMember(space.id, "ravi-2")
        const link = (memberId: typeof first.id) =>
          dispatcher.run(inviteCreate, { spaceId: space.id, kind: "member", memberId, email: null }, asha)
        const one = yield* link(first.id)
        const two = yield* link(second.id)
        yield* dispatcher.run(inviteClaim, { token: one.token }, ravi)
        // Claiming the second link marks it claimed, then finds that Ravi
        // already has a member here (D50), and fails.
        const error = yield* dispatcher.run(inviteClaim, { token: two.token }, ravi).pipe(Effect.flip)
        assert.strictEqual(error._tag, "Conflict")
        const failed = (yield* commandLogRows("invite.claim")).filter((r) => r.status === "failed")
        assert.strictEqual(failed.length, 1)
        assert.strictEqual(failed[0]!.error._tag, "Conflict")
        assert.isNull(failed[0]!.result)
        const log = yield* CommandLog
        assert.deepStrictEqual(yield* log.rowChanges(CommandId.make(failed[0]!.id)), [])
        // The second link was not left claimed: Meera can still claim it.
        const claimed = yield* dispatcher.run(inviteClaim, { token: two.token }, meera)
        assert.strictEqual(claimed.memberId, second.id)
      }))

    it.effect("a retry with the same key returns the first result and writes nothing more (D32)", () =>
      Effect.gen(function* () {
        const { ledger, member } = yield* createRetreat()
        const dispatcher = yield* Dispatcher
        const input = { ledgerId: ledger.id, form: frontedSpend(member, 1200) }
        const first = yield* dispatcher.run(entryRecord, input, asha, { idempotencyKey: "spend-1" })
        const again = yield* dispatcher.run(entryRecord, input, asha, { idempotencyKey: "spend-1" })
        assert.deepStrictEqual(again, first)
        assert.strictEqual(yield* count("accounting.entries"), 1)
        assert.strictEqual((yield* commandLogRows("entry.record")).length, 1)
        // The same key for something else is a conflict.
        const other = { ledgerId: ledger.id, form: frontedSpend(member, 900) }
        const error = yield* dispatcher.run(entryRecord, other, asha, { idempotencyKey: "spend-1" }).pipe(Effect.flip)
        assert.strictEqual(error._tag, "IdempotencyConflict")
        assert.strictEqual(yield* count("accounting.entries"), 1)
      }))

    it.effect("two runs with the same key at once converge on one result", () =>
      Effect.gen(function* () {
        const { ledger, member } = yield* createRetreat()
        const dispatcher = yield* Dispatcher
        const input = { ledgerId: ledger.id, form: frontedSpend(member, 1200) }
        const once = dispatcher.run(entryRecord, input, asha, { idempotencyKey: "spend-1" })
        const [a, b] = yield* Effect.all([once, once], { concurrency: 2 })
        assert.deepStrictEqual(a, b)
        assert.strictEqual(yield* count("accounting.entries"), 1)
        assert.deepStrictEqual((yield* commandLogRows("entry.record")).map((r) => r.status), ["succeeded"])
      }))

    it.effect("a void result is replayed too", () =>
      Effect.gen(function* () {
        const { space } = yield* createRetreat()
        const dispatcher = yield* Dispatcher
        const input = { spaceId: space.id, userId: ravi.userId, role: "admin" as const }
        yield* dispatcher.run(roleGrant, input, asha, { idempotencyKey: "grant-ravi" })
        yield* dispatcher.run(roleGrant, input, asha, { idempotencyKey: "grant-ravi" })
        assert.strictEqual((yield* commandLogRows("role.grant")).length, 1)
      }))

    it.effect("a command that learns its space in the body is in that space's history, with the roles it gave (D40, D50)", () =>
      Effect.gen(function* () {
        const { space } = yield* createRetreat()
        const dispatcher = yield* Dispatcher
        const { token } = yield* dispatcher.run(
          inviteCreate,
          { spaceId: space.id, kind: "admin", memberId: null, email: Email.make("meera@example.com") },
          asha,
        )
        yield* dispatcher.run(inviteClaim, { token }, meera)
        const rows = yield* commandLogRows()
        const byName = (name: string) => rows.find((r) => r.name === name)!
        assert.strictEqual(byName("space.create").spaceId, space.id)
        assert.include(byName("space.create").roles, "owner")
        assert.strictEqual(byName("invite.claim").spaceId, space.id)
        assert.includeMembers(byName("invite.claim").roles, ["organizer", "treasurer"])
        // A failed claim names no space: the token found none.
        yield* dispatcher.run(inviteClaim, { token }, ravi).pipe(Effect.flip)
        const failed = (yield* commandLogRows("invite.claim")).find((r) => r.status === "failed")!
        assert.strictEqual(failed.spaceId, null)
      }))

    it.effect("a replayed invite.create names the invite but does not show its token again (D48)", () =>
      Effect.gen(function* () {
        const { space } = yield* createRetreat()
        const raviMember = yield* addMember(space.id, "ravi")
        const dispatcher = yield* Dispatcher
        const input = { spaceId: space.id, kind: "member" as const, memberId: raviMember.id, email: null }
        const first = yield* dispatcher.run(inviteCreate, input, asha, { idempotencyKey: "invite-ravi" })
        const again = yield* dispatcher.run(inviteCreate, input, asha, { idempotencyKey: "invite-ravi" })
        assert.strictEqual(again.inviteId, first.inviteId)
        assert.strictEqual(again.token, "[redacted]")
        assert.notStrictEqual(first.token, "[redacted]")
        // A claim retried with its key converges too, though its token is not logged.
        const claim = yield* dispatcher.run(inviteClaim, { token: first.token }, ravi, { idempotencyKey: "claim-1" })
        const reclaim = yield* dispatcher.run(inviteClaim, { token: first.token }, ravi, { idempotencyKey: "claim-1" })
        assert.deepStrictEqual(reclaim, claim)
      }))

    it.effect("dispatch by name decodes JSON input and finds the command", () =>
      Effect.gen(function* () {
        const { space } = yield* createRetreat()
        const dispatcher = yield* Dispatcher
        const member = yield* dispatcher.dispatch(
          "member.add",
          { spaceId: space.id, handle: "ravi", displayName: "Ravi", email: "ravi@example.com" },
          asha,
        )
        assert.strictEqual((member as { handle: string }).handle, "ravi")
        const unknown = yield* dispatcher.dispatch("ledger.delete", {}, asha).pipe(Effect.flip)
        assert.strictEqual((unknown as { _tag: string })._tag, "NotFound")
        const invalid = yield* dispatcher
          .dispatch("member.add", { spaceId: space.id, handle: "Not A Handle", displayName: "x", email: null }, asha)
          .pipe(Effect.flip)
        assert.strictEqual((invalid as { _tag: string })._tag, "InvalidInput")
        assert.isTrue(dispatcher.catalog.has("entry.record"))
      }))

    it.effect("a read command runs in a read-only transaction (D37)", () =>
      Effect.gen(function* () {
        const { space } = yield* createRetreat()
        const dispatcher = yield* Dispatcher
        const Input = Schema.Struct({ spaceId: SpaceId })
        // Members is given to reads; the transaction stops it from writing.
        const sneaky = defineCommand({
          name: "member.sneak",
          doc: "A read that tries to write.",
          effects: ["read"],
          input: Input,
          success: Schema.Void,
          errors: [],
          scopeOf: (i) => Effect.succeed(i.spaceId),
          permission: { _tag: "SignedIn" },
          run: (i: typeof Input.Type) =>
            Effect.gen(function* () {
              const members = yield* Members
              yield* members.create({ spaceId: i.spaceId, handle: Handle.make("sneak"), displayName: "S", email: null })
            }).pipe(Effect.orDie),
        })
        const exit = yield* dispatcher.run(sneaky, { spaceId: space.id }, asha).pipe(Effect.exit)
        assert.isTrue(exit._tag === "Failure")
        assert.strictEqual(yield* count("members"), 1)
      }))
  })
})
