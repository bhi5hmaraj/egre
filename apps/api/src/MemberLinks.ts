// Members by email (D81). An organizer may add a person by email before the
// person has an account. When that person signs in, every unclaimed member
// with their verified email is linked to them, each through `member.link`,
// run as the person: a command, so it is in the space's history (D40), and
// it gives what an invite link's claim gives (D47).
//
// It runs at a first sign-in (Auth) and again whenever the web app asks who
// is signed in (GET /api/me), so a member added while the person was away is
// linked at their next visit. With nothing to link, that is one indexed
// query (Members.linkable). No one is told they were added (TD53), and a
// link cannot be undone yet (TD54).
import { Dispatcher } from "@egre/commands"
import { Members } from "@egre/db"
import { type Email, UserActor, type UserId } from "@egre/domain"
import { Cause, Context, Effect, Layer } from "effect"

export class MemberLinks extends Context.Service<MemberLinks, {
  // Links the user to every unclaimed member with this email, their
  // verified one, in the spaces where they have no member yet. Never fails:
  // a link that is refused, say because the user joined the space another
  // way at the same moment, is logged and left unclaimed. Concurrent calls
  // link each member once.
  readonly linkFor: (userId: UserId, email: Email) => Effect.Effect<void>
}>()("egre/api/MemberLinks") {
  static readonly layer = Layer.effect(
    MemberLinks,
    Effect.gen(function* () {
      const dispatcher = yield* Dispatcher
      const members = yield* Members

      const linkFor = Effect.fn("MemberLinks.linkFor")(function* (userId: UserId, email: Email) {
        const linkable = yield* members.linkable(email, userId)
        const actor = new UserActor({ userId })
        yield* Effect.forEach(linkable, (member) =>
          dispatcher.dispatch("member.link", { spaceId: member.spaceId, memberId: member.id }, actor, {
            // Two first sign-ins at once converge on one link and one log row.
            idempotencyKey: `member.link:${member.id}`,
          }).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logWarning(`Could not link member ${member.id} to user ${userId}`, cause)
            ),
          ), { discard: true })
      })

      return MemberLinks.of({ linkFor })
    }),
  ).pipe(Layer.provide(Members.layer))
}
