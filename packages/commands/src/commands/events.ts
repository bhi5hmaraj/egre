import { Grantee, Tuples, VisibilityPolicy } from "@egre/authz"
import { Members, Spaces } from "@egre/db"
import { Ids, OrgId, Unauthenticated } from "@egre/domain"
import { Effect } from "effect"
import { EventLedger, LedgerSpaces } from "../bridge.ts"
import { defineCommand, Outbox, signedIn } from "../contract.ts"
import { currentUser, type In, shapeOf } from "./shared.ts"

export const eventCreate = defineCommand({
  ...shapeOf("event.create"),
  doc: "Create the books of an event, in a new org. The caller becomes its owner, and a member with the given handle who attended it.",
  errors: [Unauthenticated],
  // The ledger does not exist until the body makes it.
  ledgerOf: (_input, result) => result?.ledger.id ?? null,
  permission: signedIn,
  run: Effect.fn("event.create")(function* (input: In<"event.create">) {
    const userId = yield* currentUser
    const ids = yield* Ids
    const spaces = yield* Spaces
    const members = yield* Members
    const bridge = yield* LedgerSpaces
    const outbox = yield* Outbox
    const orgId = OrgId.make(yield* ids.next)
    // A new org has no spaces, so its slugs are free; and a new space has no
    // members, so the handle is free. Those failures are bugs.
    const space = yield* spaces.create({ orgId, kind: "event", slug: input.slug, name: input.name }).pipe(
      Effect.orDie,
    )
    // S4 bridge: S5 turns on the space's modules, and accounting makes the
    // ledger then.
    const ledgerId = yield* bridge.open(space.id)
    const created = yield* members
      .create({ spaceId: space.id, handle: input.handle, displayName: input.displayName, email: null })
      .pipe(Effect.orDie)
    const member = yield* members.linkUser(created.id, userId).pipe(Effect.orDie)
    yield* outbox.enqueue({
      writes: [
        ...Tuples.ledgerInOrg(ledgerId, orgId),
        ...Tuples.role(ledgerId, "owner", Grantee.user(userId)),
        // Participants of an event see its expenses (D16).
        ...Tuples.visibility(ledgerId, VisibilityPolicy.event),
        ...Tuples.member(ledgerId, member.id),
        ...Tuples.role(ledgerId, "participant", Grantee.member(member.id)),
        ...Tuples.claim(member.id, userId),
      ],
    })
    const ledger = new EventLedger({ ...space, id: ledgerId, currency: "INR" })
    return { ledger, member }
  }),
})
