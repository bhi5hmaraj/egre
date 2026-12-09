// D48: the open join link is "Off by default, and not used for a past
// retreat". D49 leaves it out of the first release, and invites.ts says "Open
// links are off in the first release (D49)". Nothing turns it on, yet
// invite.create makes one, and every signed-in user who gets the link becomes
// a participant who sees every expense.
import { AccountingObj } from "@egre/accounting"
import { defaultModules, modules } from "@egre/api"
import { Authz } from "@egre/authz"
import { Dispatcher, inviteCreate } from "@egre/commands"
import { commandsTestLayer, commandsTestServers } from "@egre/commands/testing"
import { assert, layer } from "@effect/vitest"
import { Effect, Exit } from "effect"
import { asha, createRetreat, stranger } from "../commands/fixtures.ts"

layer(commandsTestServers)("regression: open links are off", (it) => {
  it.layer(commandsTestLayer(modules, { defaultModules }), { buildPerTest: true })((it) => {
    it.effect("invite.create refuses an open link on an event that never turned them on", () =>
      Effect.gen(function* () {
        const { space, ledger } = yield* createRetreat()
        const dispatcher = yield* Dispatcher
        const created = yield* dispatcher
          .run(inviteCreate, { spaceId: space.id, kind: "open", memberId: null, email: null }, asha)
          .pipe(Effect.exit)
        if (Exit.isSuccess(created)) {
          yield* dispatcher.dispatch("invite.claim", { token: created.value.token }, stranger)
          const sees = yield* (yield* Authz).check(stranger.userId, "can_view_expenses", AccountingObj.ledger(ledger.id))
          console.log("open link created; stranger can_view_expenses after claim:", sees)
        }
        assert.isTrue(Exit.isFailure(created), "an open link was made although open links are off")
      }))
  })
})
