import { Grantee, Obj, Tuples } from "@egre/authz"
import { Members } from "@egre/db"
import { Conflict, Forbidden, type Member, NotFound, type SpaceId, Unauthenticated, type UserId } from "@egre/domain"
import { Effect, Option } from "effect"
import { check, defineCommand, Outbox, signedIn, UserDirectory } from "../contract.ts"
import { currentUser, type In, shapeOf } from "./shared.ts"

// Links an unclaimed member to the user, and gives the user what claiming the
// member's invite link gives (invite.claim, D47): everything that names
// member:x#user now applies to them. Conflict: the member belongs to someone
// else, or the user already has a member in this space (D50).
const linkTo = Effect.fnUntraced(function* (member: Member, userId: UserId) {
  const members = yield* Members
  const outbox = yield* Outbox
  const linked = yield* members.linkUser(member.id, userId)
  yield* outbox.enqueue({ writes: Tuples.claim(member.id, userId) })
  return linked
})

// D81: an unclaimed member with an email is linked at once to the person who
// proved at sign-in that the address is theirs, unless that person already
// has a member in this space. Then the member stays unclaimed, and the
// command goes on.
const linkByEmail = Effect.fnUntraced(function* (member: Member) {
  if (member.email === null || member.userId !== null) return member
  const directory = yield* UserDirectory
  const members = yield* Members
  const owner = yield* directory.userWithEmail(member.email)
  if (Option.isNone(owner)) return member
  const already = yield* Effect.option(members.findByUser(member.spaceId, owner.value))
  if (Option.isSome(already)) return member
  return yield* linkTo(member, owner.value)
})

// The member, if it is one of this space's. An organizer of one space
// learns nothing of another's members.
const memberIn = Effect.fnUntraced(function* (spaceId: SpaceId, memberId: Member["id"]) {
  const members = yield* Members
  const member = yield* members.get(memberId)
  if (member.spaceId !== spaceId) return yield* new NotFound({ resource: "member", id: memberId })
  return member
})

export const memberAdd = defineCommand({
  ...shapeOf("member.add"),
  doc: "Add a person to an event or a group before they have an account (D47). They are a participant, and can claim the member later with an invite. With an email, the person who signed in with that verified address is linked to the member now, or when they first sign in (D81). Two members of one space cannot share an email.",
  errors: [Conflict, NotFound],
  scopeOf: (input) => Effect.succeed(input.spaceId),
  permission: check("can_manage_members", (input: In<"member.add">) => Obj.space(input.spaceId)),
  run: Effect.fn("member.add")(function* (input: In<"member.add">) {
    const members = yield* Members
    const outbox = yield* Outbox
    const member = yield* members.create(input)
    yield* outbox.enqueue({
      writes: [
        ...Tuples.member(input.spaceId, member.id),
        ...Tuples.role(input.spaceId, "participant", Grantee.member(member.id)),
      ],
    })
    return yield* linkByEmail(member)
  }),
})

export const memberUpdate = defineCommand({
  ...shapeOf("member.update"),
  doc: "Set or clear the email of a member who has not joined yet (D81). The person who signed in with that verified address is linked to the member now, or when they first sign in. A member who has joined keeps their email. Two members of one space cannot share an email.",
  errors: [Conflict, NotFound],
  scopeOf: (input) => Effect.succeed(input.spaceId),
  permission: check("can_manage_members", (input: In<"member.update">) => Obj.space(input.spaceId)),
  run: Effect.fn("member.update")(function* (input: In<"member.update">) {
    const members = yield* Members
    const member = yield* memberIn(input.spaceId, input.memberId)
    if (member.userId !== null) {
      return yield* new Conflict({ message: "This member has joined: their email is their own" })
    }
    const updated = yield* members.update(member.id, { email: input.email })
    return yield* linkByEmail(updated)
  }),
})

export const memberLink = defineCommand({
  ...shapeOf("member.link"),
  doc: "Link the signed-in user to a member of a space whose email is the address they proved at sign-in, in any case of letters (D81). Everything recorded for the member becomes theirs, as with an invite link (D47). The app runs it for them when they sign in. Linking again is the same as once.",
  errors: [Conflict, NotFound, Forbidden, Unauthenticated],
  scopeOf: (input) => Effect.succeed(input.spaceId),
  permission: signedIn,
  run: Effect.fn("member.link")(function* (input: In<"member.link">) {
    const userId = yield* currentUser
    const members = yield* Members
    const directory = yield* UserDirectory
    const member = yield* memberIn(input.spaceId, input.memberId)
    // Only the person who proved the member's email may take it.
    const owner = member.email === null ? Option.none() : yield* directory.userWithEmail(member.email)
    if (Option.isNone(owner) || owner.value !== userId) {
      return yield* new Forbidden({ action: "member.link", object: `member:${member.id}` })
    }
    if (member.userId === userId) return member
    if (member.userId !== null) return yield* new Conflict({ message: "The member belongs to another user" })
    // A sign-in at the same moment may have linked this very member since
    // it was read: linkTo converges on that.
    const already = yield* Effect.option(members.findByUser(member.spaceId, userId))
    if (Option.isSome(already) && already.value.id !== member.id) {
      return yield* new Conflict({ message: "The user already has a member in this space" })
    }
    return yield* linkTo(member, userId)
  }),
})

export const memberList = defineCommand({
  ...shapeOf("member.list"),
  doc: "List the members of an event or a group, by handle. Shows who took part, so only those who may see the members may list them: an event's organizers, and a group's participants (D6, D15).",
  errors: [],
  scopeOf: (input) => Effect.succeed(input.spaceId),
  permission: check("can_view_members", (input: In<"member.list">) => Obj.space(input.spaceId)),
  run: Effect.fn("member.list")(function* (input: In<"member.list">) {
    const members = yield* Members
    return yield* members.list(input.spaceId)
  }),
})
