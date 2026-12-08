import { Grantee, Tuples } from "@egre/authz"
import { Members, Spaces } from "@egre/db"
import { Ids, OrgId, Unauthenticated } from "@egre/domain"
import { Effect } from "effect"
import { defineCommand, Outbox, signedIn } from "../contract.ts"
import { currentUser, type In, shapeOf } from "./shared.ts"

export const spaceCreate = defineCommand({
  ...shapeOf("space.create"),
  doc: "Create an event or a group, in a new org. The caller becomes its owner, and a member with the given handle who takes part in it. Modules are turned on by their own commands, such as the one that opens its books.",
  errors: [Unauthenticated],
  // The space does not exist until the body makes it.
  scopeOf: (_input, result) => Effect.succeed(result?.space.id ?? null),
  permission: signedIn,
  run: Effect.fn("space.create")(function* (input: In<"space.create">) {
    const userId = yield* currentUser
    const ids = yield* Ids
    const spaces = yield* Spaces
    const members = yield* Members
    const outbox = yield* Outbox
    const orgId = OrgId.make(yield* ids.next)
    // A new org has no spaces, so its slugs are free; and a new space has no
    // members, so the handle is free. Those failures are bugs.
    const space = yield* spaces.create({ orgId, kind: input.kind, slug: input.slug, name: input.name }).pipe(
      Effect.orDie,
    )
    const created = yield* members
      .create({ spaceId: space.id, handle: input.handle, displayName: input.displayName, email: null })
      .pipe(Effect.orDie)
    const member = yield* members.linkUser(created.id, userId).pipe(Effect.orDie)
    yield* outbox.enqueue({
      writes: [
        ...Tuples.spaceInOrg(space.id, orgId),
        ...Tuples.role(space.id, "owner", Grantee.user(userId)),
        ...Tuples.memberVisibility(space.id, space.kind),
        ...Tuples.member(space.id, member.id),
        ...Tuples.role(space.id, "participant", Grantee.member(member.id)),
        ...Tuples.claim(member.id, userId),
      ],
    })
    return { space, member }
  }),
})
