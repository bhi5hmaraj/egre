// D76: dependencies point one way. The core (packages/*) never depends on a
// module, and a module (modules/*) never depends on another module. Apps
// compose the core with modules, so they may depend on both. And the core
// knows nothing about money (D75): outside comments, no core source names a
// ledger, except the id that the domain brands for every package.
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

// Every source file under the folder: TypeScript, SQL and OpenFGA.
const sourcesIn = (folder: string): ReadonlyArray<string> =>
  (Fs.readdirSync(Path.join(root, folder), { recursive: true, encoding: "utf8" }) as ReadonlyArray<string>)
    .filter((file) => !file.split(Path.sep).includes("node_modules") && /\.(ts|sql|fga)$/.test(file))
    .map((file) => Path.join(folder, file))

// The code of a source file without its comments: /* */ and // in
// TypeScript, -- in SQL, # in OpenFGA. A // inside a string such as a URL
// follows a non-space, so it stays.
const withoutComments = (file: string, text: string): string => {
  if (file.endsWith(".sql")) return text.replace(/--.*$/gm, "")
  if (file.endsWith(".fga")) return text.replace(/#.*$/gm, "")
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1")
}

// The one place the core may name a ledger: the branded id in the domain.
const allowed = new Set([Path.join("packages", "domain", "src", "ids.ts")])

const namesLedger = (file: string, text: string) => /ledger/i.test(withoutComments(file, text))

describe("the core and money", () => {
  it("strips comments and keeps code", () => {
    assert.isFalse(namesLedger("a.ts", "// a ledger\n/* the ledger */\nconst x = 1"))
    assert.isTrue(namesLedger("a.ts", "const url = 'file:///ledger' // fine"))
    assert.isTrue(namesLedger("a.ts", "const doc = \"opens the ledger\""))
    assert.isFalse(namesLedger("a.sql", "-- accounting.ledgers\nCREATE TABLE spaces ();"))
    assert.isTrue(namesLedger("a.sql", "CREATE TABLE ledgers ();"))
    assert.isFalse(namesLedger("a.fga", "# its ledger\ntype space"))
  })

  it("has no core source that names a ledger outside comments, but the domain's id", () => {
    const sources = sourcesIn("packages")
    assert.isAbove(sources.length, 0)
    const offenders = sources.filter(
      (file) => !allowed.has(file) && namesLedger(file, Fs.readFileSync(Path.join(root, file), "utf8")),
    )
    assert.deepStrictEqual(offenders, [])
  })
})
