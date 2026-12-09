// D69: the catalog and the registered commands agree, and each command uses
// the catalog's own schemas, so HTTP, MCP and the model see one shape. The
// registered commands are the core's and every module's, as the Dispatcher
// composes them (D76).
import { Catalog, commandNames, modules } from "@egre/api"
import { composeCatalog, coreRegistry } from "@egre/commands"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"

const registry = Effect.runSync(composeCatalog(Object.values(coreRegistry), modules))

describe("the command catalog", () => {
  it("has a registered command for every name, and no command outside it", () => {
    assert.deepStrictEqual([...registry.keys()].sort(), [...commandNames].sort())
  })

  it("registers each command under its own name, with the catalog's effects and schemas", () => {
    for (const name of commandNames) {
      const command = registry.get(name)!
      const shape = Catalog[name]
      assert.strictEqual(command.name, name)
      assert.deepStrictEqual(command.effects, shape.effects, name)
      assert.strictEqual(command.input, shape.input, name)
      assert.strictEqual(command.success, shape.success, name)
      assert.isAbove(command.doc.length, 0, name)
    }
  })
})
