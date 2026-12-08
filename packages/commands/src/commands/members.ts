import { Grantee, Obj, spaceOfLedger, Tuples } from "@egre/authz"
import { Members } from "@egre/db"
import { Conflict, NotFound } from "@egre/domain"
import { Effect, Option } from "effect"
import { LedgerSpaces } from "../bridge.ts"
import { check, defineCommand, Outbox } from "../contract.ts"
import { type In, shapeOf } from "./shared.ts"

export const memberAdd = defineCommand({
  ...shapeOf("member.add"),
  doc: "Add a person to an event's books before they have an account (D47). They are a participant, and can claim the member later with an invite.",
  errors: [Conflict, NotFound],
  ledgerOf: (input) => input.ledgerId,
  permission: check("can_manage_members", (input: In<"member.add">) => Obj.space(spaceOfLedger(input.ledgerId))),
  run: Effect.fn("member.add")(function* (input: In<"member.add">) {
    const members = yield* Members
    const outbox = yield* Outbox
    // S4 bridge: S5 takes the space from the input.
    const spaceId = yield* (yield* LedgerSpaces).spaceOf(input.ledgerId)
    const member = yield* members.create({ ...input, spaceId })
    yield* outbox.enqueue({
      writes: [
        ...Tuples.member(spaceOfLedger(input.ledgerId), member.id),
        ...Tuples.spaceRole(spaceOfLedger(input.ledgerId), "participant", Grantee.member(member.id)),
      ],
    })
    return member
  }),
})

export const memberList = defineCommand({
  ...shapeOf("member.list"),
  doc: "List the members of an event, by handle. Shows who took part, so it needs the right to see member detail (D6).",
  errors: [],
  ledgerOf: (input) => input.ledgerId,
  permission: check("can_view_member_detail", (input: In<"member.list">) => Obj.ledger(input.ledgerId)),
  run: Effect.fn("member.list")(function* (input: In<"member.list">) {
    const members = yield* Members
    // S4 bridge: S5 takes the space from the input. No ledger, no members.
    const spaceId = yield* (yield* LedgerSpaces).spaceOf(input.ledgerId).pipe(Effect.option)
    return Option.isNone(spaceId) ? [] : yield* members.list(spaceId.value)
  }),
})
