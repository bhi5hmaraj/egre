// Small helpers the command bodies share.
import { Unauthenticated } from "@egre/domain"
import { Effect } from "effect"
import { Catalog, type CommandName } from "../catalog.ts"
import { CurrentCommand } from "../contract.ts"

// The decoded input of a command in the catalog.
export type In<N extends CommandName> = (typeof Catalog)[N]["input"]["Type"]

// The catalog's shape of a command, to spread into defineCommand: one
// declaration of each schema for dispatch, HTTP, MCP and the model (D70).
export const shapeOf = <N extends CommandName>(name: N) => ({ name, ...Catalog[name] })

// The person running the command. dispatch refuses a system actor before a
// `signedIn` command runs, so Unauthenticated here means a command that
// needs a person was given the wrong permission.
export const currentUser = Effect.gen(function* () {
  const current = yield* CurrentCommand
  if (current.userId === null) return yield* new Unauthenticated()
  return current.userId
})
