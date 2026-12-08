import { Dispatcher } from "@egre/commands"
import { NotFound } from "@egre/domain"
import { Effect } from "effect"
import { Catalog, type CommandName } from "./catalog.ts"
import { type DomainError, narrowFailure } from "./errors.ts"
import { Session } from "./Session.ts"

export type CommandInput<N extends CommandName> = (typeof Catalog)[N]["input"]["Type"]
export type CommandSuccess<N extends CommandName> = (typeof Catalog)[N]["success"]["Type"]

// Runs one catalog command for the signed-in actor, through dispatch (D36,
// D44). The edge never calls a command body itself. The command comes from
// the Dispatcher's own catalog, so the edge runs whatever dispatch knows; a
// name dispatch lacks is NotFound, as dispatch itself would say.
export const runCommand = <N extends CommandName>(
  name: N,
  input: CommandInput<N>,
  idempotencyKey?: string | undefined,
): Effect.Effect<CommandSuccess<N>, DomainError, Dispatcher | Session> =>
  Effect.gen(function* () {
    const dispatcher = yield* Dispatcher
    const { actor } = yield* Session
    const command = dispatcher.catalog.get(name)
    if (command === undefined) return yield* new NotFound({ resource: "command", id: name })
    const result: CommandSuccess<N> = yield* dispatcher.run(
      command,
      input,
      actor,
      idempotencyKey === undefined ? undefined : { idempotencyKey },
    )
    return result
  }).pipe(narrowFailure)
