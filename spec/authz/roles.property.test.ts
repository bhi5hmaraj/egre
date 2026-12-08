// Property: for random sets of role, member and visibility tuples on one
// space and its ledger, OpenFGA's answers agree with a small evaluator of
// the ledger relations written in TypeScript. The evaluator reads like the
// model: if the two disagree, one of them is wrong.
import { appRolesOf, Authz, Grantee, Obj, type RelationOf, Tuples, type TupleKey, type VisibilityGrant } from "@egre/authz"
import { OpenFgaTest } from "@egre/authz/testing"
import { LedgerId, MemberId, type Role, SpaceId, UserId } from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { id } from "./fixtures.ts"

const UserFacts = Schema.Struct({
  owner: Schema.Boolean,
  organizer: Schema.Boolean,
  treasurer: Schema.Boolean,
  participant: Schema.Boolean,
})
// claimedBy: the index of the user who claimed the member, or null while
// nobody has. User 3 holds no role of their own but may claim a member.
const MemberFacts = Schema.Struct({ participant: Schema.Boolean, claimedBy: Schema.NullOr(Schema.Literals([0, 1, 2, 3])) })
const World = Schema.Struct({
  users: Schema.Tuple([UserFacts, UserFacts, UserFacts]),
  members: Schema.Tuple([MemberFacts, MemberFacts]),
  grants: Schema.Struct({
    participants_see_summary: Schema.Boolean,
    participants_see_expenses: Schema.Boolean,
    participants_see_member_detail: Schema.Boolean,
    organizers_see_member_detail: Schema.Boolean,
    public_summary: Schema.Boolean,
  }),
})
type World = typeof World.Type

const checked = [
  "owner",
  "organizer",
  "treasurer",
  "participant",
  "can_view_summary",
  "can_view_expenses",
  "can_view_member_detail",
  "can_submit_expense",
  "can_approve_expense",
  "can_record_money",
  "can_export_full",
] as const satisfies ReadonlyArray<RelationOf<"ledger">>
// The actions on people are the space's (core.fga).
const checkedOnSpace = ["can_manage_members", "can_manage_roles"] as const satisfies ReadonlyArray<RelationOf<"space">>
type Checked = (typeof checked)[number] | (typeof checkedOnSpace)[number]

// The space and ledger parts of the model, for a space outside any org and
// with no auditors. User 3 holds nothing directly.
const evaluate = (world: World, user: number): Record<Checked, boolean> => {
  const facts = world.users[user]
  const owner = facts?.owner ?? false
  const organizer = (facts?.organizer ?? false) || owner
  const treasurer = (facts?.treasurer ?? false) || owner
  const participant = (facts?.participant ?? false) ||
    world.members.some((m) => m.participant && m.claimedBy === user)
  const expenseViewer = (world.grants.participants_see_expenses && participant) || organizer || treasurer
  const memberDetailViewer = (world.grants.participants_see_member_detail && participant) ||
    (world.grants.organizers_see_member_detail && organizer) || treasurer
  return {
    owner,
    organizer,
    treasurer,
    participant,
    can_view_summary: world.grants.public_summary || (world.grants.participants_see_summary && participant) ||
      expenseViewer,
    can_view_expenses: expenseViewer,
    can_view_member_detail: memberDetailViewer,
    can_submit_expense: participant || organizer || treasurer,
    can_approve_expense: organizer || treasurer,
    can_record_money: treasurer,
    can_manage_members: organizer,
    can_manage_roles: owner,
    can_export_full: expenseViewer && memberDetailViewer,
  }
}

const appRoles = (expected: Record<Checked, boolean>): ReadonlyArray<Role> => [
  ...(expected.owner ? ["owner" as const] : expected.organizer && expected.treasurer ? ["admin" as const] : []),
  ...(expected.participant ? ["participant" as const] : []),
]

let run = 0

layer(OpenFgaTest.container, { timeout: "2 minutes" })("ledger relations", (it) => {
  it.layer(Authz.layerTest, { buildPerTest: true })((it) => {
    it.effect.prop(
      "OpenFGA agrees with the TypeScript evaluator",
      [World],
      ([world]) =>
        Effect.gen(function* () {
          const authz = yield* Authz
          // Every run gets its own space, ledger, members and users in the
          // one store.
          run += 1
          const space = SpaceId.make(id(0x30_0000 + run))
          const ledger = LedgerId.make(id(0x10_0000 + run))
          const scope = { space, ledger }
          const users = [0, 1, 2, 3].map((i) => UserId.make(`r${run}u${i}`))
          const members = [0, 1].map((i) => MemberId.make(id(0x20_0000 + run * 2 + i)))

          const tuples: Array<TupleKey> = [...Tuples.ledgerInSpace(ledger, space)]
          world.users.forEach((facts, i) => {
            const user = Grantee.user(users[i]!)
            if (facts.owner) tuples.push(...Tuples.spaceRole(space, "owner", user))
            if (facts.organizer) tuples.push(...Tuples.spaceRole(space, "organizer", user))
            if (facts.treasurer) tuples.push(...Tuples.ledgerRole(ledger, "treasurer", user))
            if (facts.participant) tuples.push(...Tuples.role(scope, "participant", user))
          })
          world.members.forEach((facts, i) => {
            const member = members[i]!
            tuples.push(...Tuples.member(space, member))
            if (facts.participant) tuples.push(...Tuples.role(scope, "participant", Grantee.member(member)))
            const claimant = facts.claimedBy === null ? undefined : users[facts.claimedBy]
            if (claimant !== undefined) tuples.push(...Tuples.claim(member, claimant))
          })
          const grants = (Object.keys(world.grants) as Array<VisibilityGrant>).filter((g) => world.grants[g])
          tuples.push(...Tuples.visibility(ledger, grants))
          yield* authz.write(tuples)

          for (const [i, user] of users.entries()) {
            const expected = evaluate(world, i)
            const actual = yield* Effect.all(
              [
                ...checked.map((relation) => authz.check(user, relation, Obj.ledger(ledger))),
                ...checkedOnSpace.map((relation) => authz.check(user, relation, Obj.space(space))),
              ],
              { concurrency: 8 },
            )
            ;[...checked, ...checkedOnSpace].forEach((relation, k) => {
              assert.strictEqual(actual[k], expected[relation], `user ${i} ${relation} in ${JSON.stringify(world)}`)
            })
            const held = yield* authz.roles(user, scope)
            const roles = ["owner", "organizer", "treasurer", "participant"] as const
            assert.deepStrictEqual(held, roles.filter((r) => expected[r]))
            assert.deepStrictEqual(appRolesOf(held), appRoles(expected))
          }
        }),
      { timeout: 120_000, arbitrary: { runs: 40 } },
    )
  })
})
