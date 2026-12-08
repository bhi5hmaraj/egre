// D48: an invite token is "stored only as a SHA-256 hash, and shown once".
// D40 keeps even token hashes out of the audit JSON. dispatch writes the
// command's result and input to command_log as they are, so the plain token
// of invite.create (result) and invite.claim (input) is kept for ever in an
// insert-only table, and command.history shows it again to anyone who may
// read the history.
import { defaultModules, modules } from "@egre/api"
import { Dispatcher, commandHistory, inviteClaim, inviteCreate } from "@egre/commands"
import { commandsTestLayer, commandsTestServers } from "@egre/commands/testing"
import { Email } from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { asha, commandLogRows, createRetreat, meera } from "../commands/fixtures.ts"

layer(commandsTestServers)("regression: invite tokens stay out of the audit trail", (it) => {
  it.layer(commandsTestLayer(modules, { defaultModules }), { buildPerTest: true })((it) => {
    it.effect("neither command.history nor command_log holds the plain token", () =>
      Effect.gen(function* () {
        const { space } = yield* createRetreat()
        const dispatcher = yield* Dispatcher
        const { token } = yield* dispatcher.run(
          inviteCreate,
          { spaceId: space.id, kind: "admin", memberId: null, email: Email.make("meera@example.com") },
          asha,
        )
        // Shown once: here. Not again from the history.
        const history = yield* dispatcher.run(commandHistory, { spaceId: space.id }, asha)
        const shownAgain = JSON.stringify(history.find((r) => r.name === "invite.create")?.result)
        yield* dispatcher.run(inviteClaim, { token }, meera)
        const claimInput = JSON.stringify((yield* commandLogRows("invite.claim"))[0]?.input)
        console.log("token:", token)
        console.log("command.history invite.create result:", shownAgain)
        console.log("command_log invite.claim input:", claimInput)
        assert.notInclude(shownAgain ?? "", token, "command.history shows the invite token again")
        const stored = JSON.stringify((yield* commandLogRows()).map((r) => [r.name, r.input, r.result]))
        assert.notInclude(stored, token, "command_log stores the plain invite token")
      }))
  })
})
