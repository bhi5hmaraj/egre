// AI import (D9, D39, D80): a person uploads a PDF or a spreadsheet; the
// extractor, an agent for
// that person, turns its rows into drafts. The extraction itself runs in the
// background (ImportWorker), outside any command.
import { check, CurrentCommand } from "@egre/commands"
import { Members } from "@egre/db"
import { Conflict, NotFound, Unauthenticated } from "@egre/domain"
import { Effect } from "effect"
import { AccountingObj } from "../authz.ts"
import { defineAccountingCommand } from "../contract.ts"
import { Drafts } from "../Drafts.ts"
import { contentBytes, fileKindOf, sha256Of, Sha256, suggestFields } from "../importing.ts"
import { Imports } from "../Imports.ts"
import { Ledgers } from "../Ledgers.ts"
import { type In, onLedger, shapeOf } from "./shared.ts"

const onLedgerObject = (input: { readonly ledgerId: In<"import.list">["ledgerId"] }) => AccountingObj.ledger(input.ledgerId)

export const importCreate = defineAccountingCommand({
  ...shapeOf("import.create"),
  doc: "Upload a file to an event's books: a bank statement, a receipt or an invoice, as a PDF, an Excel file (.xls or .xlsx) or a CSV file, in base64 with its filename and contentType. An extractor reads it in the background and drafts one entry per row for a person to review; nothing is posted (D39). The same file twice in one event is a Conflict; any other kind of file is InvalidInput. Watch its status with import.list.",
  errors: [Conflict, NotFound, Unauthenticated],
  scopeOf: onLedger,
  // The file is stored in accounting.imports, not in the command log.
  sensitive: { input: ["content"] },
  permission: check("can_import_statement", onLedgerObject),
  run: Effect.fn("import.create")(function* (input: In<"import.create">) {
    const current = yield* CurrentCommand
    // The extractor drafts for the person who uploaded (D39); a job is no one.
    if (current.userId === null) return yield* new Unauthenticated()
    const bytes = contentBytes(input.content)
    // The input's schema refuses a file of no known kind.
    const kind = fileKindOf({ ...input, bytes })
    if (kind === undefined) return yield* Effect.die(new Error("import.create: a file of no known kind passed its schema"))
    return yield* (yield* Imports).create({
      ledgerId: input.ledgerId,
      filename: input.filename.trim(),
      kind,
      bytes,
      sha256: Sha256.make(sha256Of(bytes)),
      uploadedBy: current.userId,
    })
  }),
})

export const importList = defineAccountingCommand({
  ...shapeOf("import.list"),
  doc: "The files uploaded to an event's books, newest first, each with its status: pending while the extractor reads it, ready once its rows are drafts, or failed with the reason.",
  errors: [],
  scopeOf: onLedger,
  permission: check("can_import_statement", onLedgerObject),
  run: Effect.fn("import.list")(function* (input: In<"import.list">) {
    return yield* (yield* Imports).list(input.ledgerId)
  }),
})

export const importFinish = defineAccountingCommand({
  ...shapeOf("import.finish"),
  doc: "Record what the extractor read from a pending import: one draft per row, with a suggested payer and split, or the reason it could not read the file. Run by the extractor as an agent for the uploader. Conflict: the import is not pending.",
  errors: [Conflict, NotFound],
  scopeOf: onLedger,
  permission: check("can_import_statement", onLedgerObject),
  run: Effect.fn("import.finish")(function* (input: In<"import.finish">) {
    const imports = yield* Imports
    const drafts = yield* Drafts
    const current = yield* CurrentCommand
    const ledger = yield* (yield* Ledgers).get(input.ledgerId)
    const pending = yield* imports.get(input.ledgerId, input.importId)
    const finished = yield* imports.finish(input.ledgerId, input.importId, input.outcome)
    if (input.outcome._tag === "Failed") return { import: finished, drafts: [] }
    const members = yield* (yield* Members).list(ledger.spaceId)
    const made = yield* Effect.forEach(input.outcome.rows, (row, position) =>
      drafts.create({
        ledgerId: input.ledgerId,
        from: { importId: input.importId, position },
        submittedBy: current.actor,
        payload: {
          fields: suggestFields(row, members, pending.uploadedBy),
          counterparty: row.counterparty.trim(),
          confidence: row.confidence,
        },
      }))
    return { import: finished, drafts: made }
  }),
})
