// D46: the owner is the creator of the event, and only an owner may change
// roles or visibility or close the event. role.revoke lets the only owner
// revoke "owner" from themselves. Each event gets a new org with no org
// roles, so afterwards nobody can ever manage roles, change visibility or
// close the event.
import { AccountingObj } from "@egre/accounting"
import { defaultModules, modules } from "@egre/api"
import { Authz, Obj } from "@egre/authz"
import { Dispatcher, roleRevoke } from "@egre/commands"
import { commandsTestLayer, commandsTestServers } from "@egre/commands/testing"
import { assert, layer } from "@effect/vitest"
import { Effect, Exit, Option } from "effect"
import { asha, createRetreat, grant, meera } from "../commands/fixtures.ts"

layer(commandsTestServers)("regression: an event keeps an owner", (it) => {
  it.layer(commandsTestLayer(modules, { defaultModules }), { buildPerTest: true })((it) => {
    it.effect("the only owner cannot revoke their own owner role", () =>
      Effect.gen(function* () {
        const { space, ledger } = yield* createRetreat()
        const revoke = yield* (yield* Dispatcher)
          .run(roleRevoke, { spaceId: space.id, userId: asha.userId, role: "owner" }, asha)
          .pipe(Effect.exit)
        const authz = yield* Authz
        const onSpace = Obj.space(space.id)
        const canManage = yield* authz.check(asha.userId, "can_manage_roles", onSpace)
        const canClose = yield* authz.check(asha.userId, "can_close", onSpace)
        console.log("revoke:", String(revoke), "can_manage_roles:", canManage, "can_close:", canClose)
        assert.isTrue(canManage, "the event has no owner left")
        assert.isTrue(canClose)
        assert.strictEqual(Option.getOrUndefined(Exit.findErrorOption(revoke))?._tag, "Conflict")
        // With a second owner, Asha may step down.
        yield* grant(space.id, meera, "owner")
        yield* (yield* Dispatcher).run(roleRevoke, { spaceId: space.id, userId: asha.userId, role: "owner" }, asha)
        assert.isFalse(yield* authz.check(asha.userId, "owner", AccountingObj.ledger(ledger.id)))
        assert.isTrue(yield* authz.check(meera.userId, "can_manage_roles", onSpace))
      }))
  })
})
