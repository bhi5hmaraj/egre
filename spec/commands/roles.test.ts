// role.set and role.list (D82): an owner gives each member who has joined
// exactly one of owner, admin and participant, and anyone who may see the
// members sees who holds which role. Checked through dispatch, against the
// real Postgres and OpenFGA, by what a caller can do afterwards.
import { AccountingObj } from "@egre/accounting"
import { defaultModules, modules } from "@egre/api"
import { Authz, Obj } from "@egre/authz"
import { Dispatcher, memberAdd, roleList, roleSet } from "@egre/commands"
import { commandsTestLayer, commandsTestServers } from "@egre/commands/testing"
import { Email, Handle, type Member, type Role, type SpaceId, type UserActor } from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { Effect, Exit, Option } from "effect"
import { addMember, agentFor, asha, commandLogRows, createRetreat, frontedSpend, meera, ravi, record, stranger } from "./fixtures.ts"

// A member added with the address a person signed in with: they have joined
// at once (D81).
const addJoined = (spaceId: SpaceId, person: UserActor) =>
  Effect.flatMap(Dispatcher, (d) =>
    d.run(
      memberAdd,
      {
        spaceId,
        handle: Handle.make(person.userId),
        displayName: person.userId,
        email: Email.make(`${person.userId}@example.com`),
      },
      asha,
    ))

const setRole = (spaceId: SpaceId, member: Member, role: Role, actor: UserActor | ReturnType<typeof agentFor> = asha) =>
  Effect.flatMap(Dispatcher, (d) => d.run(roleSet, { spaceId, memberId: member.id, role }, actor))

const holders = (spaceId: SpaceId, actor: UserActor = asha) =>
  Effect.flatMap(Dispatcher, (d) => d.run(roleList, { spaceId }, actor))

const failure = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E, Dispatcher>) =>
  Effect.map(Effect.exit(effect), (exit) => Option.getOrUndefined(Exit.findErrorOption(exit)))

layer(commandsTestServers)("role.set and role.list (D82)", (it) => {
  it.layer(commandsTestLayer(modules, { defaultModules }), { buildPerTest: true })((it) => {
    it.effect("an owner makes a member admin, who then keeps the books, and back to participant", () =>
      Effect.gen(function* () {
        const { space, ledger, member: ashaMember } = yield* createRetreat()
        const raviMember = yield* addJoined(space.id, ravi)
        assert.strictEqual(raviMember.userId, ravi.userId)
        assert.deepStrictEqual(yield* holders(space.id), [{ userId: asha.userId, roles: ["owner"] }])
        // Before: Ravi takes part, and may not record money.
        assert.strictEqual((yield* failure(record(ledger.id, frontedSpend(ashaMember, 1000), ravi)))?._tag, "Forbidden")

        yield* setRole(space.id, raviMember, "admin")
        assert.deepStrictEqual(yield* holders(space.id), [
          { userId: asha.userId, roles: ["owner"] },
          { userId: ravi.userId, roles: ["admin"] },
        ])
        // An admin is the books' treasurer: Ravi records money and imports.
        const entry = yield* record(ledger.id, frontedSpend(raviMember, 1000), ravi)
        assert.strictEqual(entry.seq, 1)
        const authz = yield* Authz
        assert.isTrue(yield* authz.check(ravi.userId, "can_import_statement", AccountingObj.ledger(ledger.id)))
        // Setting the same role again changes nothing.
        yield* setRole(space.id, raviMember, "admin")
        assert.deepStrictEqual((yield* holders(space.id)).map((h) => h.roles), [["owner"], ["admin"]])

        yield* setRole(space.id, raviMember, "participant")
        assert.deepStrictEqual(yield* holders(space.id), [{ userId: asha.userId, roles: ["owner"] }])
        assert.strictEqual((yield* failure(record(ledger.id, frontedSpend(raviMember, 1000), ravi)))?._tag, "Forbidden")
        assert.isFalse(yield* authz.check(ravi.userId, "can_import_statement", AccountingObj.ledger(ledger.id)))
        // His member keeps him a participant.
        assert.isTrue(yield* authz.check(ravi.userId, "participant", Obj.space(space.id)))
        // Each change is one row in the log.
        assert.strictEqual((yield* commandLogRows("role.set")).length, 3)
      }))

    it.effect("an owner hands the event to another, then steps down", () =>
      Effect.gen(function* () {
        const { space, member: ashaMember } = yield* createRetreat()
        const raviMember = yield* addJoined(space.id, ravi)
        yield* setRole(space.id, raviMember, "admin")
        yield* setRole(space.id, raviMember, "owner")
        // Owner in place of admin, not beside it.
        assert.deepStrictEqual(yield* holders(space.id), [
          { userId: asha.userId, roles: ["owner"] },
          { userId: ravi.userId, roles: ["owner"] },
        ])
        yield* setRole(space.id, ashaMember, "admin")
        assert.deepStrictEqual(yield* holders(space.id, ravi), [
          { userId: asha.userId, roles: ["admin"] },
          { userId: ravi.userId, roles: ["owner"] },
        ])
        const authz = yield* Authz
        assert.isFalse(yield* authz.check(asha.userId, "can_manage_roles", Obj.space(space.id)))
        assert.isTrue(yield* authz.check(ravi.userId, "can_manage_roles", Obj.space(space.id)))
        // Asha is no longer an owner, so she may not set roles.
        assert.strictEqual((yield* failure(setRole(space.id, raviMember, "admin", asha)))?._tag, "Forbidden")
      }))

    it.effect("the last owner cannot step down", () =>
      Effect.gen(function* () {
        const { space, member: ashaMember } = yield* createRetreat()
        for (const role of ["admin", "participant"] as const) {
          const refused = yield* failure(setRole(space.id, ashaMember, role))
          assert.strictEqual(refused?._tag, "Conflict")
          assert.strictEqual(
            (refused as { readonly message?: string }).message,
            "An event keeps an owner: make someone else owner first",
          )
        }
        // Owner again is fine: nothing changes.
        yield* setRole(space.id, ashaMember, "owner")
        assert.deepStrictEqual(yield* holders(space.id), [{ userId: asha.userId, roles: ["owner"] }])
        assert.isTrue(yield* (yield* Authz).check(asha.userId, "can_manage_roles", Obj.space(space.id)))
      }))

    it.effect("only a member who has joined can be owner or admin", () =>
      Effect.gen(function* () {
        const { space } = yield* createRetreat()
        const kiran = yield* addMember(space.id, "kiran")
        assert.strictEqual(kiran.userId, null)
        assert.strictEqual((yield* failure(setRole(space.id, kiran, "admin")))?._tag, "Conflict")
        assert.strictEqual((yield* failure(setRole(space.id, kiran, "owner")))?._tag, "Conflict")
        // Participant they are already: it succeeds and changes nothing.
        yield* setRole(space.id, kiran, "participant")
        assert.deepStrictEqual(yield* holders(space.id), [{ userId: asha.userId, roles: ["owner"] }])
      }))

    it.effect("a member of another event is not found", () =>
      Effect.gen(function* () {
        const { space } = yield* createRetreat()
        const other = yield* createRetreat(meera, "hampi")
        const meeraMember = other.member
        assert.strictEqual((yield* failure(setRole(space.id, meeraMember, "admin")))?._tag, "NotFound")
      }))

    it.effect("only an owner sets roles; only those who see the members list them", () =>
      Effect.gen(function* () {
        const { space } = yield* createRetreat()
        const raviMember = yield* addJoined(space.id, ravi)
        const meeraMember = yield* addJoined(space.id, meera)
        yield* setRole(space.id, raviMember, "admin")
        // An admin organizes the event, but does not set roles.
        assert.strictEqual((yield* failure(setRole(space.id, meeraMember, "admin", ravi)))?._tag, "Forbidden")
        assert.strictEqual((yield* failure(setRole(space.id, raviMember, "owner", ravi)))?._tag, "Forbidden")
        // Asha's agent may not either (D39).
        assert.strictEqual((yield* failure(setRole(space.id, meeraMember, "admin", agentFor("asha"))))?._tag, "Forbidden")
        // An admin sees the members, so the roles; a participant of an event
        // and a stranger do not.
        assert.strictEqual((yield* holders(space.id, ravi)).length, 2)
        assert.strictEqual((yield* failure(holders(space.id, meera)))?._tag, "Forbidden")
        assert.strictEqual((yield* failure(holders(space.id, stranger)))?._tag, "Forbidden")
      }))
  })
})
