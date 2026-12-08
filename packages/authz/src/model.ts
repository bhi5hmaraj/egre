// The permission model, seen from TypeScript.
//
// `Relations` lists every type and relation in authz/model.fga. A test
// (spec/authz/harness.test.ts) checks that this list and the model file agree,
// so a relation added to the model without being added here fails CI.
//
// The model file is turned into the JSON that OpenFGA takes with
// @openfga/syntax-transformer when a store is set up (see `loadModel`).
import { transformer } from "@openfga/syntax-transformer"
import { Effect, Schema } from "effect"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

export const Relations = {
  user: [],
  org: ["owner", "admin", "finance", "member"],
  member: ["ledger", "user"],
  ledger: [
    "org",
    // Roles
    "owner",
    "organizer",
    "treasurer",
    "auditor",
    "participant",
    // Visibility
    "summary_viewer",
    "expense_viewer",
    "member_detail_viewer",
    // Actions
    "can_view_summary",
    "can_view_expenses",
    "can_view_member_detail",
    "can_submit_expense",
    "can_approve_expense",
    "can_record_money",
    "can_manage_members",
    "can_manage_roles",
    "can_change_visibility",
    "can_issue_receipt",
    "can_import_statement",
    "can_export_full",
    "can_close",
  ],
  entry: ["ledger", "spending_of", "party", "submitter", "can_view", "can_view_all_parties", "can_comment", "can_reverse"],
  receipt: ["ledger", "recipient", "can_view", "can_void"],
  bank_import: ["ledger", "uploader", "can_view", "can_review"],
} as const satisfies Record<string, ReadonlyArray<string>>

// The conditions the model defines, with their parameters.
export const Conditions = {
  before_expiry: ["current_time", "expires_at"],
} as const satisfies Record<string, ReadonlyArray<string>>

export type FgaType = keyof typeof Relations
export type RelationOf<T extends FgaType> = (typeof Relations)[T][number]

// The relations whose tuples may carry a condition, by object type. Such a
// tuple may be stored with another condition than the one being written,
// and OpenFGA keeps one tuple per user, relation and object, so a write reads
// it first (`Authz.apply`). spec/authz/harness.test.ts checks this list
// against the model.
export const ConditionalRelations: { readonly [T in FgaType]?: ReadonlyArray<RelationOf<T>> } = {
  ledger: ["auditor"],
}

// The ledger roles in the model. The app shows fewer (`Role` in the domain,
// D46): owner, admin (organizer and treasurer) and participant.
export const LedgerRole = Schema.Literals(["owner", "organizer", "treasurer", "auditor", "participant"])
export type LedgerRole = typeof LedgerRole.Type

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

// authz/model.fga at the root of the repository.
export const modelPath: string = fileURLToPath(new URL("../../../authz/model.fga", import.meta.url))

// Turn model DSL into the JSON OpenFGA takes. A model that does not parse is a
// bug in the repository, not something a caller can act on, so it is a defect.
export const modelFromDsl = Effect.fnUntraced(function* (dsl: string) {
  const json = yield* Effect.try({
    try: () => transformer.transformDSLToJSONObject(dsl) as unknown,
    catch: (cause) => new ModelInvalid({ cause }),
  })
  return yield* Schema.decodeUnknownEffect(AuthorizationModel)(json).pipe(
    Effect.mapError((cause) => new ModelInvalid({ cause })),
  )
}, Effect.orDie)

// Read and transform authz/model.fga (or another model file).
export const loadModel = Effect.fn("Authz.loadModel")(function* (path: string = modelPath) {
  const dsl = yield* Effect.try({
    try: () => readFileSync(path, "utf8"),
    catch: (cause) => new ModelInvalid({ cause }),
  })
  return yield* modelFromDsl(dsl)
}, Effect.orDie)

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

export class ModelInvalid extends Schema.TaggedError<ModelInvalid>()("ModelInvalid", {
  cause: Schema.Defect(),
}) {}
