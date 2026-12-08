// D76: the catalog is the core's commands plus each module's, and composing
// fails when two of them register the same name.
import { accountingModule } from "@egre/accounting"
import {
  checkModelFiles,
  composeCatalog,
  defineCommand,
  DuplicateCommand,
  type EgreModule,
  ModelFileMissing,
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
