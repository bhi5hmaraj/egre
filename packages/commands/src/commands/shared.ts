// Small helpers the command bodies share.
import { Members } from "@egre/db"
import { type MemberId, NotFound, type SpaceId, Unauthenticated } from "@egre/domain"
import { Effect } from "effect"
import { CoreCatalog, type CoreCommandName } from "../catalog.ts"
import { CurrentCommand } from "../contract.ts"

// The decoded input of a command in the catalog.
export type In<N extends CoreCommandName> = (typeof CoreCatalog)[N]["input"]["Type"]

// The catalog's shape of a command, to spread into defineCommand: one
// declaration of each schema for dispatch, HTTP, MCP and the model (D70).
export const shapeOf = <N extends CoreCommandName>(name: N) => ({ name, ...CoreCatalog[name] })

// The person running the command. dispatch refuses a system actor before a
// `signedIn` command runs, so Unauthenticated here means a command that
// needs a person was given the wrong permission.
export const currentUser = Effect.gen(function* () {
  const current = yield* CurrentCommand
  if (current.userId === null) return yield* new Unauthenticated()
  return current.userId
})

// The member, if it is one of this space's. An organizer of one space
// learns nothing of another's members.
export const memberIn = Effect.fnUntraced(function* (spaceId: SpaceId, memberId: MemberId) {
  const members = yield* Members
  const member = yield* members.get(memberId)
  if (member.spaceId !== spaceId) return yield* new NotFound({ resource: "member", id: memberId })
  return member
})
