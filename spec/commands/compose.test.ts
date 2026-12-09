// D76: the catalog is the core's commands plus each module's, and composing
// fails when two of them register the same name, or when a module cannot be
// turned on as the app says.
import { accountingModule } from "@egre/accounting"
import {
  checkModelFiles,
  checkModules,
  composeCatalog,
  defineCommand,
  DuplicateCommand,
  type EgreModule,
  ModelFileMissing,
  ModuleMisconfigured,
  OnSpace,
  signedIn,
} from "@egre/commands"
import { noApi } from "@egre/commands/edge"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"

const command = (name: string) =>
  defineCommand({
    name,
    doc: `The ${name} command.`,
    effects: ["read"],
    input: Schema.Struct({}),
    success: Schema.Void,
    errors: [],
    scopeOf: () => Effect.succeed(null),
    permission: signedIn,
    run: () => Effect.void,
  })

const moduleOf = (id: string, names: ReadonlyArray<string>): EgreModule => ({
  id,
  commands: names.map(command),
  migrations: new URL(`file:///modules/${id}/migrations/`),
  authz: new URL(`file:///modules/${id}/${id}.fga`),
  roles: [],
  layer: Layer.empty,
  api: noApi,
})

describe("composeCatalog", () => {
  it.effect("holds the core's commands and every module's, by name", () =>
    Effect.gen(function* () {
      const catalog = yield* composeCatalog([command("space.create")], [
        moduleOf("books", ["entry.record", "entry.list"]),
        moduleOf("chores", ["chore.add"]),
      ])
      assert.deepStrictEqual([...catalog.keys()], ["space.create", "entry.record", "entry.list", "chore.add"])
      assert.strictEqual(catalog.get("chore.add")?.name, "chore.add")
    }))

  it.effect("fails when a module registers a name the core has", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(composeCatalog([command("space.create")], [moduleOf("books", ["space.create"])]))
      assert.deepStrictEqual(error, new DuplicateCommand({ name: "space.create", owner: "books" }))
    }))

  it.effect("fails when two modules register the same name", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        composeCatalog([], [moduleOf("books", ["entry.record"]), moduleOf("chores", ["entry.record"])]),
      )
      assert.deepStrictEqual(error, new DuplicateCommand({ name: "entry.record", owner: "chores" }))
    }))
})

describe("checkModelFiles", () => {
  it.effect("passes when fga.mod lists every module's permission model", () =>
    Effect.gen(function* () {
      yield* checkModelFiles([accountingModule])
    }))

  it.effect("fails for a module whose permission model fga.mod does not list (D76)", () =>
    Effect.gen(function* () {
      const chores = { ...moduleOf("chores", ["chore.add"]), authz: new URL("../../modules/chores/chores.fga", import.meta.url) }
      const error = yield* Effect.flip(checkModelFiles([accountingModule, chores]))
      assert.deepStrictEqual(error, new ModelFileMissing({ module: "chores", file: "modules/chores/chores.fga" }))
    }))
})

// A command of a module that sets it up in a space.
const setUp = (name: string, input: Schema.Codec<any, any> = Schema.Struct(OnSpace)) =>
  defineCommand({
    name,
    doc: `The ${name} command.`,
    effects: ["admin"],
    input,
    success: Schema.Void,
    errors: [],
    scopeOf: () => Effect.succeed(null),
    permission: signedIn,
    run: () => Effect.void,
  })

describe("checkModules", () => {
  it.effect("passes for the app's modules and its default, and for a module with nothing to set up", () =>
    Effect.gen(function* () {
      assert.strictEqual(accountingModule.enable, "ledger.open")
      yield* checkModules([accountingModule, moduleOf("chores", ["chore.add"])], ["accounting"])
    }))

  it.effect("fails when the enable command is not one of the module's commands", () =>
    Effect.gen(function* () {
      const chores = { ...moduleOf("chores", ["chore.add"]), enable: "ledger.open" }
      const error = yield* Effect.flip(checkModules([accountingModule, chores], []))
      assert.strictEqual(error._tag, "ModuleMisconfigured")
      assert.strictEqual(error.module, "chores")
    }))

  it.effect("fails when the enable command only reads, or does not take { spaceId }", () =>
    Effect.gen(function* () {
      const reads = { ...moduleOf("chores", ["chores.start"]), enable: "chores.start" }
      assert.instanceOf(yield* Effect.flip(checkModules([reads], [])), ModuleMisconfigured)
      const otherInput = {
        ...moduleOf("chores", []),
        commands: [setUp("chores.start", Schema.Struct({ listId: Schema.String }))],
        enable: "chores.start",
      }
      assert.instanceOf(yield* Effect.flip(checkModules([otherInput], [])), ModuleMisconfigured)
      const fine = { ...moduleOf("chores", []), commands: [setUp("chores.start")], enable: "chores.start" }
      yield* checkModules([fine], ["chores"])
    }))

  it.effect("fails for a module with a view but no enable command, whose result the view would show", () =>
    Effect.gen(function* () {
      const viewOnly = { ...moduleOf("chores", ["chore.add"]), view: () => Effect.succeed(null) }
      const error = yield* Effect.flip(checkModules([viewOnly], []))
      assert.strictEqual(error._tag, "ModuleMisconfigured")
      assert.strictEqual(error.module, "chores")
      assert.isFunction(accountingModule.view)
    }))

  it.effect("fails for a default module the app does not compose, or a module id that is not a ModuleId", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(checkModules([accountingModule], ["accounting", "chores"]))
      assert.deepStrictEqual(error.module, "chores")
      assert.instanceOf(yield* Effect.flip(checkModules([moduleOf("Chores!", [])], [])), ModuleMisconfigured)
    }))
})
