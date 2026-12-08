import { Obj } from "@egre/authz"
import { check, Outbox } from "@egre/commands"
import { Spaces } from "@egre/db"
import { Conflict, NotFound } from "@egre/domain"
import { Effect } from "effect"
import { AccountingTuples, VisibilityPolicy } from "../authz.ts"
import { defineAccountingCommand } from "../contract.ts"
import { Ledgers } from "../Ledgers.ts"
import { type In, shapeOf } from "./shared.ts"

export const ledgerOpen = defineAccountingCommand({
  ...shapeOf("ledger.open"),
  doc: "Turn accounting on in an event or a group: open its books, in rupees (D26, D74). Its admins keep them. Participants of an event see its expenses; a group's participants see everything (D15, D16). Only an owner may. A space has one ledger (Conflict).",
  errors: [NotFound, Conflict],
  scopeOf: (input) => Effect.succeed(input.spaceId),
  permission: check("can_manage_modules", (input: In<"ledger.open">) => Obj.space(input.spaceId)),
  run: Effect.fn("ledger.open")(function* (input: In<"ledger.open">) {
    const spaces = yield* Spaces
    const ledgers = yield* Ledgers
    const outbox = yield* Outbox
    const space = yield* spaces.get(input.spaceId)
    const ledger = yield* ledgers.create(space.id)
    yield* outbox.enqueue({
      writes: [
        ...AccountingTuples.ledgerInSpace(ledger.id, space.id),
        ...AccountingTuples.visibility(ledger.id, VisibilityPolicy[space.kind]),
      ],
    })
    return ledger
  }),
})
