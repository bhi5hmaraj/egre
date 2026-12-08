import { Grantee, spaceOfLedger, Tuples, VisibilityPolicy } from "@egre/authz"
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
    // S3 bridge (docs/tech-debt.md TD1): the event's space has no row yet and takes the ledger's id.
    // The space holds the people, and the ledger reads their roles from it.
    const space = spaceOfLedger(ledger.id)
    yield* outbox.enqueue({
      writes: [
        ...Tuples.spaceInOrg(space, orgId),
        ...Tuples.ledgerInSpace(ledger.id, space),
        ...Tuples.spaceRole(space, "owner", Grantee.user(userId)),
        // Participants of an event see its expenses (D16).
        ...Tuples.visibility(ledger.id, VisibilityPolicy.event),
        ...Tuples.member(space, member.id),
        ...Tuples.spaceRole(space, "participant", Grantee.member(member.id)),
        ...Tuples.claim(member.id, userId),
      ],
    })
    return { ledger, member }
  }),
})
