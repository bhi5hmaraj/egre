import { Obj } from "@egre/authz"
import { Effect } from "effect"
import { check, defineCommand, HistoryReader } from "../contract.ts"
import { type In, shapeOf } from "./shared.ts"

export const commandHistory = defineCommand({
  ...shapeOf("command.history"),
  doc: "The audit trail of an event, newest first: every write command, who ran it, with which roles, and whether it failed (D40, D50). Inputs carry member detail, so only those who may see the full books may read it.",
  errors: [],
  ledgerOf: (input) => input.ledgerId,
  permission: check("can_export_full", (input: In<"command.history">) => Obj.ledger(input.ledgerId)),
  run: Effect.fn("command.history")(function* (input: In<"command.history">) {
    const history = yield* HistoryReader
    return yield* history.listForLedger(input.ledgerId, input.limit === undefined ? {} : { limit: input.limit })
  }),
})
