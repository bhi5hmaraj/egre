import { Grantee, Obj, scopeOfLedger, spaceOfLedger, type TupleKey, Tuples } from "@egre/authz"
import { hashInviteToken, Invites } from "@egre/db"
import {
  Conflict,
  Forbidden,
  InvalidInput,
  type Invite,
  type InviteKind,
  InviteUnusable,
  NotFound,
  Unauthenticated,
  type UserId,
} from "@egre/domain"
import { Effect, Option } from "effect"
import { check, defineCommand, Outbox, signedIn, UserDirectory } from "../contract.ts"
import { currentUser, type In, shapeOf } from "./shared.ts"

// Why an invite of each kind cannot be made from this input, if it cannot
// (D48). Open links are off by default and not used for a past retreat
// (D48, D49); no ledger can turn them on yet, so none is made.
const refusal: Record<InviteKind, (input: In<"invite.create">) => string | undefined> = {
  member: (input) => (input.memberId === null ? "A member link needs the member it claims" : undefined),
  admin: (input) => (input.email === null ? "An admin invite needs the email it is bound to" : undefined),
  open: () => "Open join links are off: this event has not turned them on",
}

// The same address, whatever the case of its letters.
const sameEmail = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

// What claiming each kind of invite gives the user (D47, D48).
const claimTuples: Record<InviteKind, (invite: Invite, user: UserId) => ReadonlyArray<TupleKey>> = {
  // Everything that names the member now applies to the user.
  member: (invite, user) => (invite.memberId === null ? [] : Tuples.claim(invite.memberId, user)),
  admin: (invite, user) => Tuples.role(scopeOfLedger(invite.ledgerId), "admin", Grantee.user(user)),
  // Open links are off (D49): invite.create makes none. A claim would make
  // the user a participant; it makes no member, which needs a handle.
  open: (invite, user) => Tuples.role(scopeOfLedger(invite.ledgerId), "participant", Grantee.user(user)),
}

export const inviteCreate = defineCommand({
  ...shapeOf("invite.create"),
  doc: "Make an invite link (D48): a member link for one member, an admin invite bound to an email, or an open join link. The token is returned once and stored only as a hash. A retry with the same Idempotency-Key returns the invite id and the token as \"[redacted]\": revoke the invite and make another if the token was lost.",
  errors: [InvalidInput, NotFound],
  ledgerOf: (input) => input.ledgerId,
  // Shown once, here; never kept in the log. A replay shows "[redacted]".
  sensitive: { result: ["token"] },
  permission: check("can_manage_members", (input: In<"invite.create">) => Obj.space(spaceOfLedger(input.ledgerId))),
  run: Effect.fn("invite.create")(function* (input: In<"invite.create">) {
    const invites = yield* Invites
    const refused = refusal[input.kind](input)
    if (refused !== undefined) return yield* new InvalidInput({ message: refused })
    const { invite, token } = yield* invites.create(input)
    return { inviteId: invite.id, token }
  }),
})

export const inviteClaim = defineCommand({
  ...shapeOf("invite.claim"),
  doc: "Claim an invite as the signed-in user. A member link makes everything recorded for the member the user's own (D47); an admin invite makes the user an admin. An invite bound to an email (every admin invite) is only for the user who signed up with that address, in any case of letters (D48).",
  errors: [InviteUnusable, Conflict, Unauthenticated, Forbidden],
  // The ledger is known only from the token, so from the result.
  ledgerOf: (_input, result) => result?.ledgerId ?? null,
  sensitive: { input: ["token"] },
  permission: signedIn,
  run: Effect.fn("invite.claim")(function* (input: In<"invite.claim">) {
    const userId = yield* currentUser
    const invites = yield* Invites
    const outbox = yield* Outbox
    const directory = yield* UserDirectory
    const tokenHash = hashInviteToken(input.token)
    // D48: a forwarded link is no use to anyone else. The email never
    // changes, so checking before the claim is enough.
    const found = yield* invites.findByTokenHash(tokenHash)
    if (found.email !== null) {
      const own = yield* directory.emailOf(userId)
      if (Option.isNone(own) || !sameEmail(own.value, found.email)) {
        return yield* new Forbidden({ action: "invite.claim", object: `invite:${found.id}` })
      }
    }
    const invite = yield* invites.claim(tokenHash, userId)
    yield* outbox.enqueue({ writes: claimTuples[invite.kind](invite, userId) })
    return { ledgerId: invite.ledgerId, memberId: invite.kind === "member" ? invite.memberId : null }
  }),
})

export const inviteRevoke = defineCommand({
  ...shapeOf("invite.revoke"),
  doc: "Revoke an invite link that has not been claimed. Revoking twice is the same as once.",
  errors: [NotFound, Conflict],
  ledgerOf: (input) => input.ledgerId,
  permission: check("can_manage_members", (input: In<"invite.revoke">) => Obj.space(spaceOfLedger(input.ledgerId))),
  run: Effect.fn("invite.revoke")(function* (input: In<"invite.revoke">) {
    const invites = yield* Invites
    const invite = yield* invites.get(input.inviteId)
    // An admin of one event may not revoke another event's invites.
    if (invite.ledgerId !== input.ledgerId) return yield* new NotFound({ resource: "invite", id: input.inviteId })
    yield* invites.revoke(input.inviteId)
  }),
})
