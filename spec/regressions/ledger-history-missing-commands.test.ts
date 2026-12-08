// D40, D50: command.history is "the audit trail of an event: every write
// command, who ran it, with which roles". invite.claim and event.create (now
// space.create) logged ledger_id NULL (ledgerOf returned null before the body
// ran), so the claim that made someone an admin of the event, and the event's
// creation, were not in the event's history, and the claim row recorded no
// roles. They now name their space from their result (scopeOf).
import { defaultModules, modules } from "@egre/api"
import { Dispatcher, commandHistory, inviteClaim, inviteCreate } from "@egre/commands"
import { commandsTestLayer, commandsTestServers } from "@egre/commands/testing"
import { Email } from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { asha, createRetreat, meera } from "../commands/fixtures.ts"

layer(commandsTestServers)("regression: the space's history lists every write in the space", (it) => {
  it.layer(commandsTestLayer(modules, { defaultModules }), { buildPerTest: true })((it) => {
    it.effect("the claim of an admin invite, and the event's creation, are in the event's history", () =>
      Effect.gen(function* () {
        const { space } = yield* createRetreat()
        const dispatcher = yield* Dispatcher
        const { token } = yield* dispatcher.run(
          inviteCreate,
          { spaceId: space.id, kind: "admin", memberId: null, email: Email.make("meera@example.com") },
          asha,
        )
        yield* dispatcher.run(inviteClaim, { token }, meera)
        const history = yield* dispatcher.run(commandHistory, { spaceId: space.id }, asha)
        const names = history.map((r) => r.name)
        console.log("history:", JSON.stringify(names))
        assert.include(names, "invite.claim", "Meera became an admin, and the event's history does not say so")
        assert.include(names, "space.create")
      }))
  })
})
