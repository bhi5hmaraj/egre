// D69: the catalog and the registered commands agree, and each command uses
// the catalog's own schemas, so HTTP, MCP and the model see one shape.
import { Catalog, commandNames, registry } from "@egre/commands"
import { assert, describe, it } from "@effect/vitest"

describe("the command catalog", () => {
  it("has a registered command for every name, and no command outside it", () => {
    assert.deepStrictEqual(Object.keys(registry).sort(), [...commandNames].sort())
  })

  it("registers each command under its own name, with the catalog's effects and schemas", () => {
    for (const name of commandNames) {
      const command = registry[name]
      const shape = Catalog[name]
      assert.strictEqual(command.name, name)
      assert.deepStrictEqual(command.effects, shape.effects, name)
      assert.strictEqual(command.input, shape.input, name)
      assert.strictEqual(command.success, shape.success, name)
      assert.isAbove(command.doc.length, 0, name)
    }
  })
})
