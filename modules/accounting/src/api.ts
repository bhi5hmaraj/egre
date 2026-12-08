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
import { Layer, Struct } from "effect"
import { HttpApiBuilder, HttpApiEndpoint, HttpApiGroup } from "effect/http-api"
import { AccountingCatalog } from "./catalog.ts"
import { InvalidEntry, PeriodClosed, Unbalanced } from "./errors.ts"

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

export class LedgersGroup extends HttpApiGroup.make("ledgers").add(
  // Opens the books of a space; the space is in the body (D74). A space that
  // turned accounting on has them already (D76), so this is a Conflict there.
  HttpApiEndpoint.post("open", "/ledgers", {
    headers: idempotencyHeader,
    payload: input["ledger.open"].input,
    success: input["ledger.open"].success,
    error: errors,
  }),
  HttpApiEndpoint.get("balances", "/ledgers/:ledgerId/balances", {
    params: input["balances.get"].input,
    success: input["balances.get"].success,
    error: errors,
  }),
  HttpApiEndpoint.get("journal", "/ledgers/:ledgerId/journal", {
    params: input["ledger.export"].input,
    success: input["ledger.export"].success,
    error: errors,
  }),
) {}

// The groups as the app serves them: under /v1, signed in.
export const accountingGroups = [served(EntriesGroup), served(LedgersGroup)] as const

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
    .handle("open", ({ payload, headers }) => runCommand("ledger.open", payload, headers["idempotency-key"]))
    .handle("balances", ({ params }) => runCommand("balances.get", params))
    .handle("journal", ({ params }) => runCommand("ledger.export", params)),
)

export const accountingHandlers = Layer.mergeAll(entries, ledgers)

// Typed, so the app's API knows each route and its handlers.
export const accountingApi = {
  groups: accountingGroups,
  errors: accountingErrors,
  handlers: accountingHandlers,
} satisfies ModuleApi
