// D48: an admin invite is "Bound to one email address. Single use." The email
// is stored on the invite, but invite.claim never compares it with the
// claimer: whoever holds the token becomes an admin (organizer and
// treasurer), with the right to record money.
import { AccountingObj } from "@egre/accounting"
import { defaultModules, modules } from "@egre/api"
import { Authz } from "@egre/authz"
import { Dispatcher, inviteClaim, inviteCreate } from "@egre/commands"
import { commandsTestLayer, commandsTestServers } from "@egre/commands/testing"
import { Email } from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { Effect, Exit, Option } from "effect"
import { asha, createRetreat, meera, stranger } from "../commands/fixtures.ts"

layer(commandsTestServers)("regression: admin invites are bound to their email", (it) => {
  it.layer(commandsTestLayer(modules, { defaultModules }), { buildPerTest: true })((it) => {
    it.effect("a user other than the invited address cannot claim an admin invite", () =>
      Effect.gen(function* () {
        const { space, ledger } = yield* createRetreat()
        const dispatcher = yield* Dispatcher
        const invite = yield* dispatcher.run(
          inviteCreate,
          { spaceId: space.id, kind: "admin", memberId: null, email: Email.make("meera@example.com") },
          asha,
        )
        // The link was forwarded; Stranger is not meera@example.com.
        const claim = yield* dispatcher.run(inviteClaim, { token: invite.token }, stranger).pipe(Effect.exit)
        const authz = yield* Authz
        const canRecord = yield* authz.check(stranger.userId, "can_record_money", AccountingObj.ledger(ledger.id))
        console.log("claim:", String(claim), "stranger can_record_money:", canRecord)
        assert.isTrue(Exit.isFailure(claim), "Stranger claimed an admin invite bound to meera@example.com")
        assert.isFalse(canRecord)
        assert.strictEqual(Option.getOrUndefined(Exit.findErrorOption(claim))?._tag, "Forbidden")
        // The invited address claims it, whatever the case of its letters.
        const upper = yield* dispatcher.run(
          inviteCreate,
          { spaceId: space.id, kind: "admin", memberId: null, email: Email.make("Meera@Example.COM") },
          asha,
        )
        yield* dispatcher.run(inviteClaim, { token: upper.token }, meera)
        assert.isTrue(yield* authz.check(meera.userId, "can_record_money", AccountingObj.ledger(ledger.id)))
      }))
  })
})
