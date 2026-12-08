// The module contract (D75, D76). A module is a package under modules/<id>/
// that exports one EgreModule. The app composes the core with a list of
// modules; the core never imports a module, and a module never imports
// another module (spec/structure/dependencies.test.ts).
//
// The fields that exist today: the module's id, its commands, its migrations
// and the layer of services they use. The permission model file and the HTTP
// group join the contract when the core can use them (plan S3, S5, S6).
import type { Ids } from "@egre/domain"
import { Effect, type Layer, Schema } from "effect"
import type { SqlClient } from "effect/sql"
import type { AnyCommand } from "./contract.ts"

// What the core gives a module's layer to build on.
export type CoreServices = SqlClient.SqlClient | Ids

// A Layer is contravariant in what it provides, so EgreModule, with the
// default `never`, is the type of any module.
export interface EgreModule<Services = never> {
  // A slug, such as "accounting". It also names the module's Postgres
  // schema, which holds every table of the module.
  readonly id: string
  // Added to the catalog (D36). Each module owns its nouns.
  readonly commands: ReadonlyArray<AnyCommand>
  // A directory of SQL files, <id>_<name>.sql, run after the core's (D76).
  // They create the module's schema and attach the core's guards to each of
  // its tables (packages/db/migrations/0001_init.sql, "Attaching the core's
  // guards").
  readonly migrations: URL
  // The services its commands use, built over the core's. dispatch gives a
  // command only those its effect tags allow (D37, D55).
  readonly layer: Layer.Layer<Services, never, CoreServices>
}

// Two commands of the composed catalog have the same name. `owner` is the
// part that registered the second one: "core" or a module's id.
export class DuplicateCommand extends Schema.TaggedError<DuplicateCommand>()("DuplicateCommand", {
  name: Schema.String,
  owner: Schema.String,
}) {}

// The core's commands plus every module's, by name. Fails on a name that two
// of them register, so a clash stops the app at startup (D76).
export const composeCatalog = (
  core: ReadonlyArray<AnyCommand>,
  modules: ReadonlyArray<EgreModule>,
): Effect.Effect<ReadonlyMap<string, AnyCommand>, DuplicateCommand> =>
  Effect.gen(function* () {
    const catalog = new Map<string, AnyCommand>()
    const parts = [{ owner: "core", commands: core }, ...modules.map((m) => ({ owner: m.id, commands: m.commands }))]
    for (const { owner, commands } of parts) {
      for (const command of commands) {
        if (catalog.has(command.name)) return yield* new DuplicateCommand({ name: command.name, owner })
        catalog.set(command.name, command)
      }
    }
    return catalog
  })
