// Invariant 7 (D39): agents draft, people post. dispatch refuses an agent's
// post or admin command; the database refuses to log one as a success, so no
// other path can record it either. A refused attempt may still be logged as
// failed, so the trail shows who tried.
import { PgTestServer, TestDatabase } from "@egre/db/testing"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"
import { pgError, rawId } from "./fixtures.ts"

const agent = '{"_tag":"agent","agentId":"claude","onBehalfOf":"user-asha"}'

layer(PgTestServer.layer)("guard: agents never post", (it) => {
  it.layer(TestDatabase.layerWithServices, { buildPerTest: true })((it) => {
    const log = (actor: string, effects: string, status: "succeeded" | "failed") =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        yield* sql`
          INSERT INTO command_log (id, name, actor, input, effects, status, error, started_at, finished_at)
          VALUES (${rawId()}, 'test.raw', ${actor}::jsonb, '{}'::jsonb, ${effects}::text[], ${status},
                  ${status === "failed" ? "{}" : null}::jsonb, now(), now())`
      })

    it.effect("a succeeded agent command that posts or administers is refused", () =>
      Effect.gen(function* () {
        for (const effects of ["{post}", "{admin}", "{draft,post}"]) {
          const error = yield* log(agent, effects, "succeeded").pipe(Effect.flip)
          assert.strictEqual(pgError(error).code, "23514", effects)
          assert.strictEqual(pgError(error).constraint, "command_log_agents_draft", effects)
        }
      }))

    it.effect("an agent may draft and read, a person may post, and a refused agent attempt is logged as failed", () =>
      Effect.gen(function* () {
        yield* log(agent, "{draft}", "succeeded")
        yield* log(agent, "{read}", "succeeded")
        yield* log(agent, "{post}", "failed")
        yield* log('{"_tag":"user","userId":"user-asha"}', "{post}", "succeeded")
      }))
  })
})
