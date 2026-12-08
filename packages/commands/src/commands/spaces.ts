import { Grantee, Tuples } from "@egre/authz"
import { Members, Spaces } from "@egre/db"
import { Conflict, Ids, InvalidInput, NotFound, OrgId, Unauthenticated } from "@egre/domain"
import { Effect } from "effect"
import { defineCommand, ModuleSwitch, Outbox, signedIn } from "../contract.ts"
import { currentUser, type In, shapeOf } from "./shared.ts"

export const spaceCreate = defineCommand({
  ...shapeOf("space.create"),
  doc: "Create an event or a group, in a new org. The caller becomes its owner, and a member with the given handle who takes part in it. It turns on the modules named in `modules`, or the app's default modules when that is left out, such as accounting, which opens its books; [] turns none on. Each module sets itself up through its own command, in the same transaction, so either all of it happens or none. An unknown module is InvalidInput. Returns the space, the member, and what each module set up, by module id.",
  errors: [Unauthenticated, InvalidInput, NotFound, Conflict],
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
    // D76: each module, once, in the order named.
    const switcher = yield* ModuleSwitch
    const modules: Record<string, unknown> = {}
    for (const module of new Set(input.modules ?? switcher.defaults)) {
      modules[module] = yield* switcher.enable(space.id, module)
    }
    return { space, member, modules }
  }),
})
