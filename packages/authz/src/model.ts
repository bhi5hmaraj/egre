// The permission model, seen from TypeScript.
//
// The model is modular (D76): packages/authz/core.fga holds the core types,
// each module brings its own .fga file, and fga.mod at the root of the
// repository lists them all. `CoreRelations` lists every type and relation in
// core.fga, and each module lists the ones in its file. A test
// (spec/authz/harness.test.ts) checks each list against its file, so a
// relation added to a model file without being added here fails CI.
//
// The files are turned into the JSON that OpenFGA takes with
// @openfga/syntax-transformer when a store is set up (see `loadModel`).
import { transformer } from "@openfga/syntax-transformer"
import { Effect, Schema } from "effect"
import { readFileSync } from "node:fs"
import * as Path from "node:path"
import { fileURLToPath } from "node:url"

// The types and relations of one model file.
export type RelationTable = { readonly [type: string]: ReadonlyArray<string> }

// core.fga.
export const CoreRelations = {
  user: [],
  org: ["owner", "admin", "finance", "member"],
  space: [
    "org",
    // Roles
    "owner",
    "admin",
    "organizer",
    "participant",
    "member_viewer",
    // Actions
    "can_manage_members",
    "can_manage_roles",
    "can_manage_modules",
    "can_close",
    "can_view_members",
    "can_view_history",
  ],
  member: ["space", "user"],
} as const satisfies RelationTable

// Every type the core's TypeScript knows. A module lists its own types, and
// the relations it adds to the core's, in a table of its own.
export const Relations = CoreRelations

export type FgaType = keyof typeof Relations
export type RelationOf<T extends FgaType> = (typeof Relations)[T][number]

// The relations a role tuple names on a space (core.fga). An app role (D46,
// `Role` in the domain) is one of them; organizer may also be given alone.
export const SpaceRole = Schema.Literals(["owner", "admin", "organizer", "participant"])
export type SpaceRole = typeof SpaceRole.Type

// The roles the command log lists for a space (D50), in this order: the
// core's owner and organizer, then the roles that modules add to a space
// (accounting's treasurer and auditor), then participant.
export const heldRolesWith = (moduleRoles: ReadonlyArray<string>): ReadonlyArray<string> => [
  "owner",
  "organizer",
  ...moduleRoles,
  "participant",
]

export const OrgRole = Schema.Literals(["owner", "admin", "finance", "member"])
export type OrgRole = typeof OrgRole.Type

// The JSON form of an authorization model, as OpenFGA's
// WriteAuthorizationModel takes it. Its inner shape belongs to OpenFGA, so it
// is kept as JSON.
export const AuthorizationModel = Schema.Struct({
  schema_version: Schema.String,
  type_definitions: Schema.Array(Schema.Json),
  conditions: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
})
export type AuthorizationModel = typeof AuthorizationModel.Type

// fga.mod at the root of the repository: the core file and every module's.
export const modFilePath: string = fileURLToPath(new URL("../../../fga.mod", import.meta.url))

// Turn model DSL into the JSON OpenFGA takes. A model that does not parse is a
// bug in the repository, not something a caller can act on, so it is a defect.
export const modelFromDsl = Effect.fnUntraced(function* (dsl: string) {
  const json = yield* Effect.try({
    try: () => transformer.transformDSLToJSONObject(dsl) as unknown,
    catch: (cause) => new ModelInvalid({ cause }),
  })
  return yield* decodeModel(json)
}, Effect.orDie)

const decodeModel = (json: unknown) =>
  Schema.decodeUnknownEffect(AuthorizationModel)(json).pipe(Effect.mapError((cause) => new ModelInvalid({ cause })))

// One file of a modular model, by its path in fga.mod.
export interface ModelFile {
  readonly name: string
  readonly contents: string
}

const readText = (path: string) =>
  Effect.try({ try: () => readFileSync(path, "utf8"), catch: (cause) => new ModelInvalid({ cause }) })

// The files fga.mod lists, read from disk, and its schema version.
export const readModFile = Effect.fn("Authz.readModFile")(function* () {
  const text = yield* readText(modFilePath)
  const mod = yield* Effect.try({
    try: () => transformer.transformModFileToJSON(text),
    catch: (cause) => new ModelInvalid({ cause }),
  })
  const files: ReadonlyArray<ModelFile> = yield* Effect.forEach(mod.contents.value, ({ value: name }) =>
    Effect.map(readText(Path.join(Path.dirname(modFilePath), name)), (contents) => ({ name, contents })))
  return { schemaVersion: mod.schema.value, files }
}, Effect.orDie)

// Read fga.mod and the files it lists, and combine them into one model. Each
// file goes through transformModularDSLToJSONObject, and the parts are merged
// and checked together: a module may extend a core type, but not a type that
// no file defines.
export const loadModel = Effect.fn("Authz.loadModel")(function* () {
  const { schemaVersion, files } = yield* readModFile()
  const json = yield* Effect.try({
    // Through JSON text, which drops the fields the transformer leaves
    // undefined.
    try: () => JSON.parse(JSON.stringify(transformer.transformModuleFilesToModel([...files], schemaVersion))) as unknown,
    catch: (cause) => new ModelInvalid({ cause }),
  })
  return yield* decodeModel(json)
}, Effect.orDie)

// The types and relations that one model file declares or extends, read
// with transformModularDSLToJSONObject. For the test that each TypeScript
// list matches its file.
export const relationsInFile = (file: ModelFile): Effect.Effect<Record<string, ReadonlyArray<string>>> =>
  Effect.try({
    try: () => {
      const { authorizationModel, typeDefExtensions } = transformer.transformModularDSLToJSONObject(file.contents)
      const types = [...authorizationModel.type_definitions, ...typeDefExtensions.values()]
      return Object.fromEntries(types.map((t) => [t.type, Object.keys(t.relations ?? {})]))
    },
    catch: (cause) => new ModelInvalid({ cause }),
  }).pipe(Effect.orDie)

// Two models are the same when they print to the same DSL. OpenFGA returns a
// stored model with small differences in its JSON (empty fields, ids, and
// relations in another order), so the JSON cannot be compared directly.
// Sorting object keys first puts relations in one order.
type ModelJson = Parameters<typeof transformer.transformJSONToDSL>[0]

const sortKeys = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sortKeys)
    : value !== null && typeof value === "object"
    ? Object.fromEntries(
      Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, sortKeys(v)]),
    )
    : value

// A model that cannot be printed is never the same as another.
export const sameModel = (a: unknown, b: unknown): Effect.Effect<boolean> =>
  Effect.try({
    try: () =>
      transformer.transformJSONToDSL(sortKeys(a) as ModelJson) ===
        transformer.transformJSONToDSL(sortKeys(b) as ModelJson),
    catch: (cause) => new ModelInvalid({ cause }),
  }).pipe(Effect.orElseSucceed(() => false))

// The relations whose tuples may carry a condition, by object type, as the
// model defines them: in any file, such as accounting's auditor. Such a
// tuple may be stored with another condition than the one being written, and
// OpenFGA keeps one tuple per user, relation and object, so a write reads it
// first (`Authz.apply`).
export const conditionalRelationsOf = (model: AuthorizationModel): ReadonlyMap<string, ReadonlyArray<string>> => {
  type Metadata = { relations?: Record<string, { directly_related_user_types?: Array<{ condition?: string }> }> }
  return new Map(
    model.type_definitions.flatMap((t) => {
      const def = t as { type: string; metadata?: Metadata | null }
      const conditional = Object.entries(def.metadata?.relations ?? {})
        .filter(([, r]) => (r.directly_related_user_types ?? []).some((u) => (u.condition ?? "") !== ""))
        .map(([name]) => name)
        .sort()
      return conditional.length === 0 ? [] : [[def.type, conditional] as const]
    }),
  )
}

export class ModelInvalid extends Schema.TaggedError<ModelInvalid>()("ModelInvalid", {
  cause: Schema.Defect(),
}) {}
