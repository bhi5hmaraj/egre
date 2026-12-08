import { Grantee, Obj, Tuples } from "@egre/authz"
import { Effect } from "effect"
import { check, defineCommand, Outbox } from "../contract.ts"
import { type In, shapeOf } from "./shared.ts"

// Roles live in OpenFGA only (D50), so these commands change no row: they
// queue tuples, and the command log keeps the history.

export const roleGrant = defineCommand({
  ...shapeOf("role.grant"),
  doc: "Give a signed-up user a role in one event (D46, D50): owner, admin or participant. Only an owner may.",
  errors: [],
  ledgerOf: (input) => input.ledgerId,
  permission: check("can_manage_roles", (input: In<"role.grant">) => Obj.ledger(input.ledgerId)),
  run: Effect.fn("role.grant")(function* (input: In<"role.grant">) {
    const outbox = yield* Outbox
    yield* outbox.enqueue({ writes: Tuples.role(input.ledgerId, input.role, Grantee.user(input.userId)) })
  }),
})

export const roleRevoke = defineCommand({
  ...shapeOf("role.revoke"),
  doc: "Take a role in one event away from a user. Only an owner may. A role given to their member, such as participant, stays.",
  errors: [],
  ledgerOf: (input) => input.ledgerId,
  permission: check("can_manage_roles", (input: In<"role.revoke">) => Obj.ledger(input.ledgerId)),
  run: Effect.fn("role.revoke")(function* (input: In<"role.revoke">) {
    const outbox = yield* Outbox
    yield* outbox.enqueue({ deletes: Tuples.role(input.ledgerId, input.role, Grantee.user(input.userId)) })
  }),
})
