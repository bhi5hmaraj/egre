// Accounting at the HTTP edge (D19, D54, D76): money is in a ledger,
// /v1/ledgers/{ledgerId}/... (D75). Each route runs exactly one command of
// AccountingCatalog through dispatch. Payloads and successes are the
// catalog's own schemas, split between path and body, so routes and
// commands cannot drift (D59). The app adds these groups to its API.
import {
  type CoreError,
  commandRunner,
  coreErrors,
  idempotencyHeader,
  type ModuleApi,
  moduleApi,
  served,
  withStatus,
} from "@egre/commands/edge"
import { InvalidInput, type LedgerId } from "@egre/domain"
import { Effect, Layer, Schema, Stream, Struct } from "effect"
import { Multipart } from "effect/http"
import { HttpApiBuilder, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import { AccountingCatalog } from "./catalog.ts"
import { InvalidEntry, PeriodClosed, Unbalanced } from "./errors.ts"
import { fileKindOf, ImportContent, maxImportBytes } from "./importing.ts"

// The statuses of accounting's own errors (D54).
export const accountingErrors = [
  withStatus(InvalidEntry, 422),
  withStatus(Unbalanced, 422),
  withStatus(PeriodClosed, 409),
] as const
export type AccountingError = (typeof accountingErrors)[number]["Type"]

// What a money route may fail with: a core error or an accounting one.
const errors = [...coreErrors, ...accountingErrors] as const

// Fails to compile when an accounting error has no status above.
type Listed = CoreError | AccountingError
const listsEveryError: [Exclude<InvalidEntry | Unbalanced | PeriodClosed, Listed>] extends [never] ? true : never =
  true
void listsEveryError

const onLedger = ["ledgerId"] as const
const input = AccountingCatalog

export class EntriesGroup extends HttpApiGroup.make("entries").add(
  HttpApiEndpoint.post("record", "/ledgers/:ledgerId/entries", {
    params: input["entry.record"].input.mapFields(Struct.pick(onLedger)),
    headers: idempotencyHeader,
    payload: input["entry.record"].input.mapFields(Struct.omit(onLedger)),
    success: input["entry.record"].success,
    error: errors,
  }),
  HttpApiEndpoint.post("reverse", "/ledgers/:ledgerId/entries/:entryId/reversal", {
    params: input["entry.reverse"].input.mapFields(Struct.pick(["ledgerId", "entryId"])),
    headers: idempotencyHeader,
    payload: input["entry.reverse"].input.mapFields(Struct.omit(["ledgerId", "entryId"])),
    success: input["entry.reverse"].success,
    error: errors,
  }),
  HttpApiEndpoint.get("list", "/ledgers/:ledgerId/entries", {
    params: input["entry.list"].input.mapFields(Struct.pick(onLedger)),
    query: input["entry.list"].input.mapFields(Struct.omit(onLedger)),
    success: input["entry.list"].success,
    error: errors,
  }),
) {}

// ledger.open has no route: it is accounting's `enable` command, which runs
// only nested in space.create or module.enable (D76).
export class LedgersGroup extends HttpApiGroup.make("ledgers").add(
  HttpApiEndpoint.get("balances", "/ledgers/:ledgerId/balances", {
    params: input["balances.get"].input,
    success: input["balances.get"].success,
    error: errors,
  }),
  HttpApiEndpoint.get("insights", "/ledgers/:ledgerId/insights", {
    params: input["ledger.insights"].input,
    success: input["ledger.insights"].success,
    error: errors,
  }),
  HttpApiEndpoint.get("journal", "/ledgers/:ledgerId/journal", {
    params: input["ledger.export"].input,
    success: input["ledger.export"].success,
    error: errors,
  }),
) {}

// AI import (D9, D80): upload a PDF or a spreadsheet, watch it, and review
// its drafts. The upload takes JSON, with the file as base64 as
// import.create has it, or a multipart form with the file in its `file`
// field. import.finish has no route: the import worker runs it.
const onDraft = ["ledgerId", "draftId"] as const
const fileUpload = Schema.Struct({
  file: Schema.String.annotate({
    description: "The file, at most 10 MB: a PDF, an Excel file (.xls or .xlsx) or a CSV file",
    format: "binary",
  }),
}).pipe(HttpApiSchema.asMultipartStream({ maxParts: 4, maxFileSize: maxImportBytes }))

export class ImportsGroup extends HttpApiGroup.make("imports").add(
  HttpApiEndpoint.post("create", "/ledgers/:ledgerId/imports", {
    params: input["import.create"].input.mapFields(Struct.pick(onLedger)),
    headers: idempotencyHeader,
    payload: [input["import.create"].input.mapFields(Struct.omit(onLedger)), fileUpload],
    success: input["import.create"].success,
    error: errors,
  }),
  HttpApiEndpoint.get("list", "/ledgers/:ledgerId/imports", {
    params: input["import.list"].input,
    success: input["import.list"].success,
    error: errors,
  }),
  HttpApiEndpoint.get("drafts", "/ledgers/:ledgerId/drafts", {
    params: input["draft.list"].input.mapFields(Struct.pick(onLedger)),
    // ?import= narrows the list to one import's drafts.
    query: Schema.Struct({ import: input["draft.list"].input.fields.importId }),
    success: input["draft.list"].success,
    error: errors,
  }),
  HttpApiEndpoint.patch("editDraft", "/ledgers/:ledgerId/drafts/:draftId", {
    params: input["draft.edit"].input.mapFields(Struct.pick(onDraft)),
    headers: idempotencyHeader,
    payload: input["draft.edit"].input.mapFields(Struct.omit(onDraft)),
    success: input["draft.edit"].success,
    error: errors,
  }),
  HttpApiEndpoint.post("acceptDraft", "/ledgers/:ledgerId/drafts/:draftId/accept", {
    params: input["draft.accept"].input,
    headers: idempotencyHeader,
    success: input["draft.accept"].success,
    error: errors,
  }),
  HttpApiEndpoint.post("discardDraft", "/ledgers/:ledgerId/drafts/:draftId/discard", {
    params: input["draft.discard"].input,
    headers: idempotencyHeader,
    success: input["draft.discard"].success,
    error: errors,
  }),
) {}

// The groups as the app serves them: under /v1, signed in.
export const accountingGroups = [served(EntriesGroup), served(LedgersGroup), served(ImportsGroup)] as const

const runCommand = commandRunner(AccountingCatalog, errors)
const api = moduleApi(...accountingGroups)

const entries = HttpApiBuilder.group(api, "entries", (handlers) =>
  handlers
    .handle("record", ({ params, payload, headers }) =>
      runCommand("entry.record", { ...params, ...payload }, headers["idempotency-key"]),
    )
    .handle("reverse", ({ params, payload, headers }) =>
      runCommand("entry.reverse", { ...params, ...payload }, headers["idempotency-key"]),
    )
    .handle("list", ({ params, query }) => runCommand("entry.list", { ...params, ...query })),
)

const ledgers = HttpApiBuilder.group(api, "ledgers", (handlers) =>
  handlers
    .handle("balances", ({ params }) => runCommand("balances.get", params))
    .handle("insights", ({ params }) => runCommand("ledger.insights", params))
    .handle("journal", ({ params }) => runCommand("ledger.export", params)),
)

// The file of a multipart upload: its one file, read into memory (at most
// 10 MB, by the limits above), as import.create takes it.
const fromForm = (ledgerId: LedgerId, parts: Stream.Stream<Multipart.Part, Multipart.MultipartError>) =>
  Effect.gen(function* () {
    const files = yield* parts.pipe(
      Stream.filter(Multipart.isFile),
      Stream.mapEffect((file) => Effect.map(file.contentEffect, (bytes) => ({ file, bytes }))),
      Stream.runCollect,
      Effect.mapError((error) =>
        new InvalidInput({
          message: error.reason._tag === "FileTooLarge" || error.reason._tag === "BodyTooLarge"
            ? "The file may be at most 10 MB."
            : "The upload could not be read.",
        })
      ),
    )
    const [first] = files
    if (first === undefined || files.length > 1) return yield* new InvalidInput({ message: "Upload one file." })
    // Browsers send an .xls file with no type, or application/octet-stream.
    const contentType = first.file.contentType === "" ? undefined : first.file.contentType
    if (fileKindOf({ filename: first.file.name, contentType, bytes: first.bytes }) === undefined) {
      return yield* new InvalidInput({ message: "The file must be a PDF, an Excel file (.xls or .xlsx) or a CSV file." })
    }
    const content = yield* Schema.decodeUnknownEffect(ImportContent)(Buffer.from(first.bytes).toString("base64")).pipe(
      Effect.mapError(() => new InvalidInput({ message: "The file must be at most 10 MB." })),
    )
    return { ledgerId, filename: first.file.name, ...(contentType === undefined ? {} : { contentType }), content }
  })

const importsHandlers = HttpApiBuilder.group(api, "imports", (handlers) =>
  handlers
    .handle("create", ({ params, payload, headers }) =>
      Effect.gen(function* () {
        const input = Stream.isStream(payload)
          ? yield* fromForm(params.ledgerId, payload as Stream.Stream<Multipart.Part, Multipart.MultipartError>)
          : { ...params, ...payload }
        return yield* runCommand("import.create", input, headers["idempotency-key"])
      }))
    .handle("list", ({ params }) => runCommand("import.list", params))
    .handle("drafts", ({ params, query }) =>
      runCommand("draft.list", query.import === undefined ? params : { ...params, importId: query.import }))
    .handle("editDraft", ({ params, payload, headers }) =>
      runCommand("draft.edit", { ...params, ...payload }, headers["idempotency-key"]))
    .handle("acceptDraft", ({ params, headers }) => runCommand("draft.accept", params, headers["idempotency-key"]))
    .handle("discardDraft", ({ params, headers }) => runCommand("draft.discard", params, headers["idempotency-key"])),
)

export const accountingHandlers = Layer.mergeAll(entries, ledgers, importsHandlers)

// Typed, so the app's API knows each route and its handlers.
export const accountingApi = {
  groups: accountingGroups,
  errors: accountingErrors,
  handlers: accountingHandlers,
} satisfies ModuleApi
