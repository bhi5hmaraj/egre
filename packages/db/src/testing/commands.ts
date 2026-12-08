import { type Actor, CommandId, CommandLogRecord, type EffectTag, Ids, type LedgerId, type SpaceId, SystemActor } from "@egre/domain"
import { Clock, Effect } from "effect"
import { CommandLog } from "../CommandLog.ts"
import { Db } from "../Db.ts"

export interface AsCommandOptions {
  readonly name?: string
  readonly module?: string | null
  readonly spaceId?: SpaceId | null
  readonly ledgerId?: LedgerId | null
  readonly actor?: Actor
  readonly effects?: ReadonlyArray<EffectTag>
}

// Runs `self` the way `dispatch` will: in one transaction under a new command
// id, with a command log row written before commit. For tests and fixtures
// until `dispatch` exists. A failure rolls everything back and logs nothing.
export const asCommand = <A, E, R>(self: Effect.Effect<A, E, R>, options: AsCommandOptions = {}) =>
  Effect.gen(function* () {
    const db = yield* Db
    const log = yield* CommandLog
    const ids = yield* Ids
    const id = CommandId.make(yield* ids.next)
    const startedAt = new Date(yield* Clock.currentTimeMillis)
    return yield* db.withCommand(id)(
      Effect.tap(self, () =>
        Effect.gen(function* () {
          const finishedAt = new Date(yield* Clock.currentTimeMillis)
          yield* log
            .record(
              new CommandLogRecord({
                id,
                name: options.name ?? "test.command",
                module: options.module ?? null,
                spaceId: options.spaceId ?? null,
                ledgerId: options.ledgerId ?? null,
                actor: options.actor ?? new SystemActor({ job: "test" }),
                roles: [],
                input: {},
                effects: options.effects ?? ["post"],
                status: "succeeded",
                result: null,
                error: null,
                selfApproved: false,
                requestId: null,
                idempotencyKey: null,
                traceId: null,
                startedAt,
                finishedAt,
              }),
            )
            .pipe(Effect.orDie)
        }),
      ),
    )
  })
