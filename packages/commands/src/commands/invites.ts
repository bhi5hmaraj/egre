import { Grantee, Obj, type TupleKey, Tuples } from "@egre/authz"
import { hashInviteToken, Invites } from "@egre/db"
import {
  Conflict,
  InvalidInput,
  type Invite,
  type InviteKind,
  InviteUnusable,
  NotFound,
  Unauthenticated,
  type UserId,
} from "@egre/domain"
import { Effect } from "effect"
import { check, defineCommand, Outbox, signedIn } from "../contract.ts"
import { currentUser, type In, shapeOf } from "./shared.ts"

// What each kind of invite needs when it is made (D48).
const missingField: Record<InviteKind, (input: In<"invite.create">) => string | undefined> = {
  member: (input) => (input.memberId === null ? "A member link needs the member it claims" : undefined),
  admin: (input) => (input.email === null ? "An admin invite needs the email it is bound to" : undefined),
  open: () => undefined,
}

// What claiming each kind of invite gives the user (D47, D48).
const claimTuples: Record<InviteKind, (invite: Invite, user: UserId) => ReadonlyArray<TupleKey>> = {
  // Everything that names the member now applies to the user.
  member: (invite, user) => (invite.memberId === null ? [] : Tuples.claim(invite.memberId, user)),
  admin: (invite, user) => Tuples.role(invite.ledgerId, "admin", Grantee.user(user)),
  // Open links are off in the first release (D49). A claim makes the user a
  // participant; it makes no member, which needs a handle.
  open: (invite, user) => Tuples.role(invite.ledgerId, "participant", Grantee.user(user)),
}

export const inviteCreate = defineCommand({
  ...shapeOf("invite.create"),
  doc: "Make an invite link (D48): a member link for one member, an admin invite bound to an email, or an open join link. The token is returned once and stored only as a hash. A retry with the same Idempotency-Key returns the invite id and the token as \"[redacted]\": revoke the invite and make another if the token was lost.",
  errors: [InvalidInput, NotFound],
  ledgerOf: (input) => input.ledgerId,
  // Shown once, here; never kept in the log. A replay shows "[redacted]".
  sensitive: { result: ["token"] },
  permission: check("can_manage_members", (input: In<"invite.create">) => Obj.ledger(input.ledgerId)),
  run: Effect.fn("invite.create")(function* (input: In<"invite.create">) {
    const invites = yield* Invites
    const missing = missingField[input.kind](input)
    if (missing !== undefined) return yield* new InvalidInput({ message: missing })
    const { invite, token } = yield* invites.create(input)
    return { inviteId: invite.id, token }
  }),
})

export const inviteClaim = defineCommand({
  ...shapeOf("invite.claim"),
  doc: "Claim an invite as the signed-in user. A member link makes everything recorded for the member the user's own (D47); an admin invite makes the user an admin.",
  errors: [InviteUnusable, Conflict, Unauthenticated],
  // The ledger is known only from the token, so from the result.
  ledgerOf: (_input, result) => result?.ledgerId ?? null,
  sensitive: { input: ["token"] },
  permission: signedIn,
  run: Effect.fn("invite.claim")(function* (input: In<"invite.claim">) {
    const userId = yield* currentUser
    const invites = yield* Invites
    const outbox = yield* Outbox
    const invite = yield* invites.claim(hashInviteToken(input.token), userId)
    yield* outbox.enqueue({ writes: claimTuples[invite.kind](invite, userId) })
    return { ledgerId: invite.ledgerId, memberId: invite.kind === "member" ? invite.memberId : null }
  }),
})

export const inviteRevoke = defineCommand({
  ...shapeOf("invite.revoke"),
  doc: "Revoke an invite link that has not been claimed. Revoking twice is the same as once.",
  errors: [NotFound, Conflict],
  ledgerOf: (input) => input.ledgerId,
  permission: check("can_manage_members", (input: In<"invite.revoke">) => Obj.ledger(input.ledgerId)),
  run: Effect.fn("invite.revoke")(function* (input: In<"invite.revoke">) {
    const invites = yield* Invites
    const invite = yield* invites.get(input.inviteId)
    // An admin of one event may not revoke another event's invites.
    if (invite.ledgerId !== input.ledgerId) return yield* new NotFound({ resource: "invite", id: input.inviteId })
    yield* invites.revoke(input.inviteId)
  }),
})
