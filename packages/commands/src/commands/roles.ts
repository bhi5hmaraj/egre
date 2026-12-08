import { Grantee, Obj, scopeOfLedger, spaceOfLedger, Tuples } from "@egre/authz"
import { Conflict } from "@egre/domain"
import { Effect } from "effect"
import { check, defineCommand, Outbox, RoleReader } from "../contract.ts"
import { type In, shapeOf } from "./shared.ts"

// Roles live in OpenFGA only (D50), so these commands change no row: they
// queue tuples, and the command log keeps the history.

export const roleGrant = defineCommand({
  ...shapeOf("role.grant"),
  doc: "Give a signed-up user a role in one event (D46, D50): owner, admin or participant. Only an owner may.",
  errors: [],
  ledgerOf: (input) => input.ledgerId,
  permission: check("can_manage_roles", (input: In<"role.grant">) => Obj.space(spaceOfLedger(input.ledgerId))),
  run: Effect.fn("role.grant")(function* (input: In<"role.grant">) {
    const outbox = yield* Outbox
    yield* outbox.enqueue({ writes: Tuples.role(scopeOfLedger(input.ledgerId), input.role, Grantee.user(input.userId)) })
  }),
})

export const roleRevoke = defineCommand({
  ...shapeOf("role.revoke"),
  doc: "Take a role in one event away from a user. Only an owner may. A role given to their member, such as participant, stays. The last owner keeps the role: grant owner to someone else first (Conflict).",
  errors: [Conflict],
  ledgerOf: (input) => input.ledgerId,
  permission: check("can_manage_roles", (input: In<"role.revoke">) => Obj.space(spaceOfLedger(input.ledgerId))),
  run: Effect.fn("role.revoke")(function* (input: In<"role.revoke">) {
    const outbox = yield* Outbox
    // D46: only an owner manages roles, visibility and closing, so an event
    // without one could never be managed again.
    if (input.role === "owner") {
      const owners = yield* (yield* RoleReader).owners(input.ledgerId)
      const left = [...owners.direct.filter((user) => user !== input.userId), ...owners.throughOrg]
      if (left.length === 0) {
        return yield* new Conflict({ message: "An event keeps an owner: make someone else owner first" })
      }
    }
    yield* outbox.enqueue({ deletes: Tuples.role(scopeOfLedger(input.ledgerId), input.role, Grantee.user(input.userId)) })
  }),
})
