import { Grantee, Obj, Tuples } from "@egre/authz"
import { Conflict, NotFound, type SpaceId, type UserId } from "@egre/domain"
import { Effect } from "effect"
import { check, defineCommand, Outbox, RoleReader } from "../contract.ts"
import { type In, memberIn, shapeOf } from "./shared.ts"

// Roles live in OpenFGA only (D50), so these commands change no row: they
// queue tuples, and the command log keeps the history.

export const roleGrant = defineCommand({
  ...shapeOf("role.grant"),
  doc: "Give a signed-up user a role in one event or group (D46, D50): owner, admin or participant. An admin also keeps the books. Only an owner may.",
  errors: [],
  scopeOf: (input) => Effect.succeed(input.spaceId),
  permission: check("can_manage_roles", (input: In<"role.grant">) => Obj.space(input.spaceId)),
  run: Effect.fn("role.grant")(function* (input: In<"role.grant">) {
    const outbox = yield* Outbox
    yield* outbox.enqueue({ writes: Tuples.role(input.spaceId, input.role, Grantee.user(input.userId)) })
  }),
})

// D46: only an owner manages roles, visibility and closing, so a space
// without one could never be managed again. Conflict when no owner but the
// user would be left.
const keepAnOwner = Effect.fnUntraced(function* (spaceId: SpaceId, userId: UserId) {
  const owners = yield* (yield* RoleReader).owners(spaceId)
  const left = [...owners.direct.filter((user) => user !== userId), ...owners.throughOrg]
  if (left.length === 0) {
    return yield* new Conflict({ message: "An event keeps an owner: make someone else owner first" })
  }
})

export const roleRevoke = defineCommand({
  ...shapeOf("role.revoke"),
  doc: "Take a role in one event or group away from a user. Only an owner may. A role given to their member, such as participant, stays. The last owner keeps the role: grant owner to someone else first (Conflict).",
  errors: [Conflict],
  scopeOf: (input) => Effect.succeed(input.spaceId),
  permission: check("can_manage_roles", (input: In<"role.revoke">) => Obj.space(input.spaceId)),
  run: Effect.fn("role.revoke")(function* (input: In<"role.revoke">) {
    const outbox = yield* Outbox
    if (input.role === "owner") yield* keepAnOwner(input.spaceId, input.userId)
    yield* outbox.enqueue({ deletes: Tuples.role(input.spaceId, input.role, Grantee.user(input.userId)) })
  }),
})

export const roleSet = defineCommand({
  ...shapeOf("role.set"),
  doc: "Make a member of an event or a group its owner, an admin or only a participant (D82). The person keeps exactly that role: making someone admin takes owner away, and participant takes both away. Every member stays a participant. Only an owner may. Owner and admin need a member who has joined (Conflict); participant for one who has not changes nothing. The last owner keeps the role: make someone else owner first (Conflict). A member of another event is NotFound.",
  errors: [Conflict, NotFound],
  scopeOf: (input) => Effect.succeed(input.spaceId),
  permission: check("can_manage_roles", (input: In<"role.set">) => Obj.space(input.spaceId)),
  run: Effect.fn("role.set")(function* (input: In<"role.set">) {
    const outbox = yield* Outbox
    const member = yield* memberIn(input.spaceId, input.memberId)
    const userId = member.userId
    if (userId === null) {
      if (input.role === "participant") return
      return yield* new Conflict({ message: "Only a person who has joined can be owner or admin" })
    }
    if (input.role !== "owner") yield* keepAnOwner(input.spaceId, userId)
    const owner = Tuples.role(input.spaceId, "owner", Grantee.user(userId))
    const admin = Tuples.role(input.spaceId, "admin", Grantee.user(userId))
    // One enqueue, so the change reaches OpenFGA whole. The member's own
    // participant tuple is never touched.
    switch (input.role) {
      case "owner":
        return yield* outbox.enqueue({ writes: owner, deletes: admin })
      case "admin":
        return yield* outbox.enqueue({ writes: admin, deletes: owner })
      case "participant":
        return yield* outbox.enqueue({ deletes: [...owner, ...admin] })
    }
  }),
})

export const roleList = defineCommand({
  ...shapeOf("role.list"),
  doc: "List who holds a role in an event or a group by a role of their own (D82): each user with their roles, of owner, admin and participant. A member who only takes part, as every member does, is not listed. Those who may see the members may list them.",
  errors: [],
  scopeOf: (input) => Effect.succeed(input.spaceId),
  permission: check("can_view_members", (input: In<"role.list">) => Obj.space(input.spaceId)),
  run: Effect.fn("role.list")(function* (input: In<"role.list">) {
    return yield* (yield* RoleReader).direct(input.spaceId)
  }),
})
