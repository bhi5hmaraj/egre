// D76: dependencies point one way. The core (packages/*) never depends on a
// module, and a module (modules/*) never depends on another module. Apps
// compose the core with modules, so they may depend on both.
import { assert, describe, it } from "@effect/vitest"
import * as Fs from "node:fs"
import * as Path from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../../", import.meta.url))

interface Manifest {
  readonly dir: string
  readonly name: string
  readonly dependsOn: ReadonlyArray<string>
}

// Every package.json one level under the folder, with every kind of dependency.
const manifestsIn = (folder: string): ReadonlyArray<Manifest> => {
  const base = Path.join(root, folder)
  if (!Fs.existsSync(base)) return []
  return Fs.readdirSync(base, { withFileTypes: true })
    .filter((d) => d.isDirectory() && Fs.existsSync(Path.join(base, d.name, "package.json")))
    .map((d) => {
      const json = JSON.parse(Fs.readFileSync(Path.join(base, d.name, "package.json"), "utf8")) as Record<string, unknown>
      const kinds = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]
      const dependsOn = kinds.flatMap((k) => Object.keys((json[k] ?? {}) as Record<string, string>))
      return { dir: `${folder}/${d.name}`, name: String(json.name), dependsOn }
    })
}

const core = manifestsIn("packages")
const modules = manifestsIn("modules")
const apps = manifestsIn("apps")
const moduleNames = new Set(modules.map((m) => m.name))

// "packages/commands -> @egre/accounting" for each dependency on a module.
const onModules = (manifest: Manifest) =>
  manifest.dependsOn.filter((d) => moduleNames.has(d)).map((d) => `${manifest.dir} -> ${d}`)

describe("package dependencies", () => {
  it("finds the core packages and the apps", () => {
    assert.isAbove(core.length, 0)
    assert.isAbove(apps.length, 0)
  })

  it("has no core package that depends on a module", () => {
    assert.deepStrictEqual(core.flatMap(onModules), [])
  })

  it("has no module that depends on another module", () => {
    assert.deepStrictEqual(modules.flatMap(onModules), [])
  })
})
