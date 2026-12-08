import { Obj } from "@egre/authz"
import { Effect } from "effect"
import { check, defineCommand, HistoryReader } from "../contract.ts"
import { type In, shapeOf } from "./shared.ts"

export const commandHistory = defineCommand({
  ...shapeOf("command.history"),
  doc: "The audit trail of an event or a group, newest first: every write command of the core and of its modules, who ran it, with which roles, and whether it failed (D40, D50). Inputs name members and amounts, so only those who may see the members may read it.",
  errors: [],
  scopeOf: (input) => Effect.succeed(input.spaceId),
  permission: check("can_view_history", (input: In<"command.history">) => Obj.space(input.spaceId)),
  run: Effect.fn("command.history")(function* (input: In<"command.history">) {
    const history = yield* HistoryReader
    return yield* history.listForSpace(input.spaceId, input.limit === undefined ? {} : { limit: input.limit })
  }),
})
