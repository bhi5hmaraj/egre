// AI import (D9, D39): a person uploads a PDF, an extractor reads its rows,
// and each row becomes a draft that a person accepts, edits or discards.
// This file holds the shapes and the pure rules: the uploaded file, the rows
// an extractor returns, a draft's fields, and the suggestion made for each
// row. The commands are in commands/imports.ts and commands/drafts.ts.
import { CalendarDate, DraftId, EntryId, LedgerId, type Member, MemberId, UserId } from "@egre/domain"
import { Schema } from "effect"
import { createHash } from "node:crypto"
import { Amount, type EntryForm } from "./forms.ts"
import { BankImportId, Category, Weight } from "./values.ts"

// ---------------------------------------------------------------------------
// The uploaded file

// The most a file may be: 10 MiB.
export const maxImportBytes = 10 * 1024 * 1024

// Base64 that decodes to `bytes` bytes, without decoding it.
const decodedLength = (b64: string): number =>
  (b64.length / 4) * 3 - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0)

const pdfMagic = "%PDF-"

/**
 * A PDF file, as base64 without line breaks: at most 10 MiB once decoded,
 * and starting with "%PDF-". JSON carries it as a string, so the command
 * log, HTTP and MCP all see one encoding; it is redacted in the log.
 */
export const PdfContent = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/, {
      expected: "a file as base64",
    }),
    Schema.makeFilter((s: string) => s.length > 0, { expected: "a file that is not empty" }),
    Schema.makeFilter((s: string) => decodedLength(s) <= maxImportBytes, { expected: "a file of at most 10 MB" }),
    Schema.makeFilter((s: string) => Buffer.from(s.slice(0, 8), "base64").toString("latin1").startsWith(pdfMagic), {
      expected: "a PDF file",
    }),
  ),
  Schema.brand("PdfContent"),
)
export type PdfContent = typeof PdfContent.Type

/** The bytes of the file. */
export const pdfBytes = (content: PdfContent): Uint8Array => Buffer.from(content, "base64")

/** The SHA-256 of the file, as 64 lowercase hex digits. */
export const sha256Of = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex")

export const Sha256 = Schema.String.pipe(Schema.check(Schema.isPattern(/^[0-9a-f]{64}$/)), Schema.brand("Sha256"))
export type Sha256 = typeof Sha256.Type

/** A file name as the person's computer gave it: 1 to 255 characters. */
export const FileName = Schema.String.pipe(
  Schema.check(
    Schema.makeFilter((s: string) => s.trim().length > 0, { expected: "a file name" }),
    Schema.isMaxLength(255),
  ),
)

// pending: waiting for the extractor. ready: its rows are drafts. failed: the
// extractor could not read it, and `error` says why.
export const ImportStatus = Schema.Literals(["pending", "ready", "failed"])
export type ImportStatus = typeof ImportStatus.Type

/** An uploaded file and how its reading went. The bytes stay in the database. */
export class Import extends Schema.Class<Import>("Import")({
  id: BankImportId,
  ledgerId: LedgerId,
  filename: Schema.String,
  sha256: Sha256,
  uploadedBy: UserId,
  status: ImportStatus,
  error: Schema.NullOr(Schema.String),
  // Rows the extractor returned that did not decode, and were left out.
  droppedRows: Schema.Int,
}) {}

// ---------------------------------------------------------------------------
// What an extractor reads from a file

export const Direction = Schema.Literals(["in", "out"])
export type Direction = typeof Direction.Type

/** How sure the extractor is of a row, from 0 to 1. */
export const Confidence = Schema.Finite.pipe(Schema.check(Schema.isBetween({ minimum: 0, maximum: 1 })))

/** A line of text a person reads in a table: 1 to 200 characters. */
export const Description = Schema.String.pipe(
  Schema.check(
    Schema.makeFilter((s: string) => s.trim().length > 0, { expected: "a description" }),
    Schema.isMaxLength(200),
  ),
)

/** The categories an extractor chooses from, as the web app offers them. */
export const importCategories = ["Food", "Accommodation", "Travel", "Activities", "Supplies", "Other"] as const

/** One row of a statement, receipt or invoice, as an extractor reads it. */
export const ExtractedRow = Schema.Struct({
  date: CalendarDate,
  description: Description,
  // Paise, positive (D26). `direction` says which way it went.
  amount: Amount,
  direction: Direction,
  // Who the money went to or came from, as the file names them.
  counterparty: Schema.String.pipe(Schema.check(Schema.isMaxLength(200))),
  category: Category,
  confidence: Confidence,
})
export type ExtractedRow = typeof ExtractedRow.Type

const decodeRow = Schema.decodeUnknownOption(ExtractedRow)

/** The rows that decode, and how many did not. */
export const decodeRows = (raw: ReadonlyArray<unknown>): { rows: ReadonlyArray<ExtractedRow>; dropped: number } => {
  const rows: Array<ExtractedRow> = []
  for (const item of raw) {
    const row = decodeRow(item)
    if (row._tag === "Some") rows.push(row.value)
  }
  return { rows, dropped: raw.length - rows.length }
}

/** What the extractor made of a file: rows, or why it could not read it. */
export const ImportOutcome = Schema.TaggedUnion({
  Extracted: { rows: Schema.Array(ExtractedRow), dropped: Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0))) },
  Failed: { error: Schema.NonEmptyString },
})
export type ImportOutcome = typeof ImportOutcome.Type

// ---------------------------------------------------------------------------
// Drafts

/**
 * What a person reviews and may change before accepting a draft. Money out
 * becomes a `spend+split` entry: the payer fronted it, and it is split
 * equally among `among`. Money in becomes a `payment`: the payer paid it to
 * `receivedBy`. A field the entry needs may be empty until the person
 * fills it in; accepting then fails with InvalidEntry.
 */
export const DraftFields = Schema.Struct({
  date: CalendarDate,
  description: Description,
  amount: Amount,
  direction: Direction,
  category: Category,
  payer: Schema.NullOr(MemberId),
  among: Schema.Array(MemberId),
  receivedBy: Schema.NullOr(MemberId),
})
export type DraftFields = typeof DraftFields.Type

// pending: waiting for a person. approved: accepted, and `entryId` is the
// entry it posted. rejected: discarded. (withdrawn is for a submitter who
// takes a draft back; no command does that yet.)
export const DraftStatus = Schema.Literals(["pending", "approved", "rejected", "withdrawn"])
export type DraftStatus = typeof DraftStatus.Type

export class Draft extends Schema.Class<Draft>("Draft")({
  id: DraftId,
  ledgerId: LedgerId,
  importId: Schema.NullOr(BankImportId),
  status: DraftStatus,
  // Goes up by one with each change, so an edit says which version it read.
  version: Schema.Int,
  fields: DraftFields,
  // As the file names them, kept beside the fields.
  counterparty: Schema.String,
  // The extractor's confidence; none for a draft a person wrote.
  confidence: Schema.NullOr(Confidence),
  entryId: Schema.NullOr(EntryId),
}) {}

// What accounting.drafts keeps in its payload column.
export const DraftPayload = Schema.Struct({
  fields: DraftFields,
  counterparty: Schema.String,
  confidence: Schema.NullOr(Confidence),
})
export type DraftPayload = typeof DraftPayload.Type

// Lowercase letters and digits, words separated by one space.
const normalize = (text: string): string =>
  text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()

// Whether `name` appears in `text` as whole words.
const mentions = (text: string, name: string): boolean =>
  name !== "" && ` ${text} `.includes(` ${name} `)

/**
 * The member the counterparty names: by display name or handle, as whole
 * words. None when no member or more than one matches equally well.
 */
export const memberNamed = (counterparty: string, members: ReadonlyArray<Member>): Member | undefined => {
  const text = normalize(counterparty)
  const scored = members
    .map((m) => ({
      member: m,
      score: Math.max(
        mentions(text, normalize(m.displayName)) ? normalize(m.displayName).length : 0,
        mentions(text, normalize(m.handle)) ? normalize(m.handle).length : 0,
      ),
    }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
  const [first, second] = scored
  return first === undefined || (second !== undefined && second.score === first.score) ? undefined : first.member
}

/**
 * The fields suggested for a row. Money out: paid by the member the
 * counterparty names, else by the uploader's member, split equally among
 * every member. Money in: paid by the member the counterparty names, else no
 * one yet, and received by the uploader's member.
 */
export const suggestFields = (row: ExtractedRow, members: ReadonlyArray<Member>, uploader: UserId): DraftFields => {
  const named = memberNamed(row.counterparty, members)
  const own = members.find((m) => m.userId === uploader)
  const base = { date: row.date, description: row.description.trim(), amount: row.amount, category: row.category }
  return row.direction === "out"
    ? {
      ...base,
      direction: "out",
      payer: (named ?? own)?.id ?? null,
      among: [...members].sort((a, b) => (a.handle < b.handle ? -1 : a.handle > b.handle ? 1 : 0)).map((m) => m.id),
      receivedBy: null,
    }
    : { ...base, direction: "in", payer: named?.id ?? null, among: [], receivedBy: own?.id ?? null }
}

/**
 * The entry form a draft posts, or why it cannot post yet. The members are
 * the ledger's space's; a field that names anyone else is refused.
 */
export const formOfDraft = (
  draft: { readonly id: DraftId; readonly importId: BankImportId | null; readonly fields: DraftFields; readonly counterparty: string },
  members: ReadonlyArray<Member>,
): EntryForm | string => {
  const f = draft.fields
  const ref = (id: MemberId | null) => {
    const m = members.find((x) => x.id === id)
    return m === undefined ? undefined : { id: m.id, handle: m.handle }
  }
  const header = {
    date: f.date,
    payee: f.description.trim(),
    memo: draft.counterparty.trim(),
    source: draft.importId === null ? ("agent_draft" as const) : ("bank_import" as const),
    sourceRef: `draft:${draft.id}`,
  }
  const payer = ref(f.payer)
  if (payer === undefined) return f.payer === null ? "Choose who paid." : "The payer is not a member of this event."
  if (f.direction === "in") {
    const receiver = ref(f.receivedBy)
    if (receiver === undefined) {
      return f.receivedBy === null ? "Choose who received it." : "The receiver is not a member of this event."
    }
    return { _tag: "payment", ...header, member: payer, amount: f.amount, receivedBy: { _tag: "Custody", member: receiver } }
  }
  const among = [...new Set(f.among)].map(ref)
  if (among.length === 0) return "Choose who shares it."
  const shares = among.flatMap((m) => (m === undefined ? [] : [{ member: m, weight: Weight.make(1) }]))
  if (shares.length !== among.length) return "Someone in the split is not a member of this event."
  return {
    _tag: "spend+split",
    ...header,
    amount: f.amount,
    category: f.category,
    subcategory: null,
    paidBy: { _tag: "Fronted", member: payer },
    among: shares as [typeof shares[number], ...typeof shares],
  }
}
