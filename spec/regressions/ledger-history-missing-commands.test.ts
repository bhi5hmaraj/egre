// D40, D50: command.history is "the audit trail of an event: every write
// command, who ran it, with which roles". invite.claim and event.create log
// ledger_id NULL (ledgerOf returns null before the body runs), so the claim
// that made someone an admin of the event, and the event's creation, are not
// in the event's history, and the claim row records no roles.
import { modules } from "@egre/api"
import { Dispatcher, commandHistory, inviteClaim, inviteCreate } from "@egre/commands"
import { commandsTestLayer, commandsTestServers } from "@egre/commands/testing"
import { Email } from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { asha, createRetreat, meera } from "../commands/fixtures.ts"

layer(commandsTestServers)("regression: the ledger history lists every write on the ledger", (it) => {
  it.layer(commandsTestLayer(modules), { buildPerTest: true })((it) => {
    it.effect("the claim of an admin invite, and the event's creation, are in the event's history", () =>
      Effect.gen(function* () {
        const { ledger } = yield* createRetreat()
        const dispatcher = yield* Dispatcher
        const { token } = yield* dispatcher.run(
          inviteCreate,
          { ledgerId: ledger.id, kind: "admin", memberId: null, email: Email.make("meera@example.com") },
          asha,
        )
        yield* dispatcher.run(inviteClaim, { token }, meera)
        const history = yield* dispatcher.run(commandHistory, { ledgerId: ledger.id }, asha)
        const names = history.map((r) => r.name)
        console.log("history:", JSON.stringify(names))
        assert.include(names, "invite.claim", "Meera became an admin, and the event's history does not say so")
        assert.include(names, "event.create")
      }))
  })
})
