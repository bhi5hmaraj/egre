// D64: every command in the catalog has a model command and a rule in the
// model, and the model has nothing the catalog does not.
import { Catalog, commandNames } from "@egre/commands"
import { assert, describe, it } from "@effect/vitest"
import { rules } from "../model/permissions.ts"
import { modelCommands } from "./commands.ts"

describe("the model and the catalog", () => {
  const catalog = [...commandNames].sort()

  it("has a model command for every catalog command, and none for a name outside it", () => {
    assert.deepStrictEqual(Object.keys(modelCommands).sort(), catalog)
  })

  it("has a permission rule for every catalog command, and none for a name outside it", () => {
    assert.deepStrictEqual(Object.keys(rules).sort(), catalog)
  })

  it("gives each command the effects the catalog declares", () => {
    for (const name of commandNames) assert.deepStrictEqual(rules[name].effects, Catalog[name].effects, name)
  })
})
