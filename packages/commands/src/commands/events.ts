import { Grantee, Tuples, VisibilityPolicy } from "@egre/authz"
import { Ledgers, Members } from "@egre/db"
import { Ids, OrgId, Unauthenticated } from "@egre/domain"
import { Effect } from "effect"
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
    const ledgers = yield* Ledgers
    const members = yield* Members
    const outbox = yield* Outbox
    const orgId = OrgId.make(yield* ids.next)
    // A new org has no ledgers, so its slugs are free; and a new ledger has no
    // members, so the handle is free. Those failures are bugs.
    const ledger = yield* ledgers.create({ orgId, kind: "event", slug: input.slug, name: input.name }).pipe(
      Effect.orDie,
    )
    const created = yield* members
      .create({ ledgerId: ledger.id, handle: input.handle, displayName: input.displayName, email: null })
      .pipe(Effect.orDie)
    const member = yield* members.linkUser(created.id, userId).pipe(Effect.orDie)
    yield* outbox.enqueue({
      writes: [
        ...Tuples.ledgerInOrg(ledger.id, orgId),
        ...Tuples.role(ledger.id, "owner", Grantee.user(userId)),
        // Participants of an event see its expenses (D16).
        ...Tuples.visibility(ledger.id, VisibilityPolicy.event),
        ...Tuples.member(ledger.id, member.id),
        ...Tuples.role(ledger.id, "participant", Grantee.member(member.id)),
        ...Tuples.claim(member.id, userId),
      ],
    })
    return { ledger, member }
  }),
})
