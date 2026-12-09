// Accounting's commands: names, inputs and outputs (D70, D76). The bodies
// are in src/commands/. The app composes this catalog with the core's.
import { Limit, OnSpace } from "@egre/commands"
import { DraftId, EntryId, LedgerId, MemberId } from "@egre/domain"
import { Schema } from "effect"
import { EntryForm } from "./forms.ts"
import {
  contentBytes,
  Draft,
  DraftFields,
  fileKindOf,
  FileName,
  Import,
  ImportContent,
  ImportOutcome,
  MediaType,
} from "./importing.ts"
import { AccountBalance, Entry, Insights, Ledger, MemberBalance } from "./records.ts"
import { BankImportId, EntrySeq, Paise } from "./values.ts"

// The input field of a command on one ledger.
export const OnLedger = { ledgerId: LedgerId }

// A suggested transfer that clears balances (D61).
export class Settlement extends Schema.Class<Settlement>("Settlement")({
  from: MemberId,
  to: MemberId,
  amount: Paise,
}) {}

export const AccountingCatalog = {
  // Opens a space's books (D74): accounting's `enable` command, which the core
  // runs nested when a space turns accounting on (D76).
  "ledger.open": {
    effects: ["admin"],
    input: Schema.Struct(OnSpace),
    success: Ledger,
  },
  // Posts money from a form. The ledger core builds the postings (D61).
  "entry.record": {
    effects: ["post"],
    input: Schema.Struct({ ...OnLedger, form: EntryForm }),
    success: Entry,
  },
  // Posts the negation of an entry, with a reason (D11).
  "entry.reverse": {
    effects: ["post"],
    input: Schema.Struct({ ...OnLedger, entryId: EntryId, reason: Schema.NonEmptyString }),
    success: Entry,
  },
  "entry.list": {
    effects: ["read"],
    input: Schema.Struct({ ...OnLedger, afterSeq: Schema.optional(EntrySeq), limit: Schema.optional(Limit) }),
    success: Schema.Array(Entry),
  },
  "balances.get": {
    effects: ["read"],
    input: Schema.Struct(OnLedger),
    success: Schema.Struct({
      accounts: Schema.Array(AccountBalance),
      members: Schema.Array(MemberBalance),
      settlements: Schema.Array(Settlement),
    }),
  },
  // The numbers behind the event page's charts (docs/spec.md, Views).
  "ledger.insights": {
    effects: ["read"],
    input: Schema.Struct(OnLedger),
    success: Insights,
  },
  // The whole ledger as a Ledger/hledger journal.
  "ledger.export": {
    effects: ["read"],
    input: Schema.Struct(OnLedger),
    success: Schema.Struct({ journal: Schema.String }),
  },
  // AI import (D9, D39, D80). Stores a PDF or a spreadsheet for the
  // extractor, which reads it in the background and drafts its rows with
  // import.finish. The file must be of a kind AI import reads (fileKindOf).
  "import.create": {
    effects: ["draft"],
    input: Schema.Struct({
      ...OnLedger,
      filename: FileName,
      contentType: Schema.optional(MediaType),
      content: ImportContent,
    }).check(Schema.makeFilter(
      (input) => fileKindOf({ ...input, bytes: contentBytes(input.content) }) !== undefined,
      { expected: "a PDF, an Excel file (.xls or .xlsx) or a CSV file" },
    )),
    success: Import,
  },
  "import.list": {
    effects: ["read"],
    input: Schema.Struct(OnLedger),
    success: Schema.Array(Import),
  },
  // What the extractor made of a pending import: one draft per row, or why
  // it failed. Run by the extractor as an agent for the uploader (D39).
  "import.finish": {
    effects: ["draft"],
    input: Schema.Struct({ ...OnLedger, importId: BankImportId, outcome: ImportOutcome }),
    success: Schema.Struct({ import: Import, drafts: Schema.Array(Draft) }),
  },
  "draft.list": {
    effects: ["read"],
    input: Schema.Struct({ ...OnLedger, importId: Schema.optional(BankImportId) }),
    success: Schema.Array(Draft),
  },
  // A person changes a pending draft's fields, at the version they read.
  "draft.edit": {
    effects: ["draft"],
    input: Schema.Struct({
      ...OnLedger,
      draftId: DraftId,
      version: Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(1))),
      fields: DraftFields,
    }),
    success: Draft,
  },
  // A person posts a pending draft, as entry.record posts a form (D39).
  "draft.accept": {
    effects: ["post"],
    input: Schema.Struct({ ...OnLedger, draftId: DraftId }),
    success: Schema.Struct({ draft: Draft, entry: Entry }),
  },
  "draft.discard": {
    effects: ["draft"],
    input: Schema.Struct({ ...OnLedger, draftId: DraftId }),
    success: Draft,
  },
} as const

export type AccountingCommandName = keyof typeof AccountingCatalog
