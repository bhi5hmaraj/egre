import { Grantee, Obj, Tuples } from "@egre/authz"
import { Members } from "@egre/db"
import { Conflict, NotFound } from "@egre/domain"
import { Effect } from "effect"
import { check, defineCommand, Outbox } from "../contract.ts"
import { type In, shapeOf } from "./shared.ts"

export const memberAdd = defineCommand({
  ...shapeOf("member.add"),
  doc: "Add a person to an event or a group before they have an account (D47). They are a participant, and can claim the member later with an invite.",
  errors: [Conflict, NotFound],
  scopeOf: (input) => Effect.succeed(input.spaceId),
  permission: check("can_manage_members", (input: In<"member.add">) => Obj.space(input.spaceId)),
  run: Effect.fn("member.add")(function* (input: In<"member.add">) {
    const members = yield* Members
    const outbox = yield* Outbox
    const member = yield* members.create(input)
    yield* outbox.enqueue({
      writes: [
        ...Tuples.member(input.spaceId, member.id),
        ...Tuples.role(input.spaceId, "participant", Grantee.member(member.id)),
      ],
    })
    return member
  }),
})

export const memberList = defineCommand({
  ...shapeOf("member.list"),
  doc: "List the members of an event or a group, by handle. Shows who took part, so only those who may see the members may list them: an event's organizers, and a group's participants (D6, D15).",
  errors: [],
  scopeOf: (input) => Effect.succeed(input.spaceId),
  permission: check("can_view_members", (input: In<"member.list">) => Obj.space(input.spaceId)),
  run: Effect.fn("member.list")(function* (input: In<"member.list">) {
    const members = yield* Members
    return yield* members.list(input.spaceId)
  }),
})
