// The module contract (D75, D76). A module is a package under modules/<id>/
// that exports one EgreModule. The app composes the core with a list of
// modules; the core never imports a module, and a module never imports
// another module (spec/structure/dependencies.test.ts).
import { modFilePath, readModFile } from "@egre/authz"
import type { Members, Spaces } from "@egre/db"
import { type Ids, ModuleId, type SpaceId } from "@egre/domain"
import { Effect, type Layer, Schema } from "effect"
import type { SqlClient } from "effect/sql"
import * as Path from "node:path"
import { fileURLToPath } from "node:url"
import type { AnyCommand } from "./contract.ts"
import type { ModuleApi } from "./edge.ts"

// What the core gives a module's layer to build on: the database, ids, and
// the core's spaces and members, which a module's records hang on (D74).
export type CoreServices = SqlClient.SqlClient | Ids | Spaces | Members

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
  // Its OpenFGA module file (schema 1.2). fga.mod must list it: composing
  // the app checks that (`checkModelFiles`).
  readonly authz: URL
  // The roles its model file adds to a space, which the command log lists
  // with the core's (D50), such as accounting's treasurer.
  readonly roles: ReadonlyArray<string>
  // The services its commands use, built over the core's. dispatch gives a
  // command only those its effect tags allow (D37, D55).
  readonly layer: Layer.Layer<Services, never, CoreServices>
  // Its HTTP routes and the statuses of its own errors (`@egre/commands/edge`).
  readonly api: ModuleApi
  // The name of its own command that sets it up in a space, such as
  // accounting's ledger.open. Turning the module on runs it through
  // dispatch, nested in the command that turns it on, with the input
  // { spaceId } (D76). Composing the app checks that the command is the
  // module's, writes, and takes that input. None: turning it on only
  // records it.
  readonly enable?: string
  // What the module shows a client about itself in a space, such as the
  // books accounting opened there: what its `enable` command set up, as it
  // is now, encoded with that command's success schema, so a client reads
  // it as it reads what turning the module on returned. The core's space
  // reads (SpaceReader) call it for each space that has turned the module
  // on, in a read-only transaction, over the core's services; the module
  // provides its own. Only a module with an `enable` command has one
  // (`checkModules`).
  readonly view?: (spaceId: SpaceId) => Effect.Effect<unknown, never, CoreServices>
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

// A module's permission model file is not in fga.mod, so its types are not in
// the model OpenFGA checks against.
export class ModelFileMissing extends Schema.TaggedError<ModelFileMissing>()("ModelFileMissing", {
  module: Schema.String,
  file: Schema.String,
}) {}

// Every module's .fga file is listed in fga.mod (D76).
export const checkModelFiles = (
  modules: ReadonlyArray<EgreModule>,
): Effect.Effect<void, ModelFileMissing> =>
  Effect.gen(function* () {
    const { files } = yield* readModFile()
    const root = Path.dirname(modFilePath)
    const listed = new Set(files.map((f) => Path.resolve(root, f.name)))
    for (const module of modules) {
      const file = fileURLToPath(module.authz)
      if (!listed.has(Path.resolve(file))) {
        return yield* new ModelFileMissing({ module: module.id, file: Path.relative(root, file) })
      }
    }
  })

// A module's id, its `enable` command or a default module is wrong, so the
// app cannot turn the module on as D76 says.
export class ModuleMisconfigured extends Schema.TaggedError<ModuleMisconfigured>()("ModuleMisconfigured", {
  module: Schema.String,
  message: Schema.String,
}) {}

// Any space id: `enable` commands must take an input of this shape.
const probe = { spaceId: "00000000-0000-7000-8000-000000000000" }

// Each module's id is a ModuleId, its `enable` command, if any, is one of
// its own commands that writes and takes { spaceId }, a module with a
// `view` has an `enable` command, and every default module is one of the
// modules (D76).
export const checkModules = (
  modules: ReadonlyArray<EgreModule>,
  defaults: ReadonlyArray<string>,
): Effect.Effect<void, ModuleMisconfigured> =>
  Effect.gen(function* () {
    for (const module of modules) {
      const wrong = (message: string) => new ModuleMisconfigured({ module: module.id, message })
      if (!Schema.is(ModuleId)(module.id)) return yield* wrong("Its id is not a ModuleId")
      if (module.enable === undefined) {
        if (module.view !== undefined) return yield* wrong("It has a view but no enable command, whose result it shows")
        continue
      }
      const command = module.commands.find((c) => c.name === module.enable)
      if (command === undefined) return yield* wrong(`Its enable command ${module.enable} is not one of its commands`)
      if (command.effects.every((tag) => tag === "read")) {
        return yield* wrong(`Its enable command ${module.enable} only reads`)
      }
      const input = Schema.decodeUnknownExit(command.input as Schema.Codec<unknown, unknown>)(probe)
      if (input._tag === "Failure") return yield* wrong(`Its enable command ${module.enable} does not take { spaceId }`)
    }
    for (const id of defaults) {
      if (!modules.some((module) => module.id === id)) {
        return yield* new ModuleMisconfigured({ module: id, message: "A default module that the app does not compose" })
      }
    }
  })
