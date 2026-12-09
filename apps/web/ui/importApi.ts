// The AI import routes (D9) as the web app calls them. Types are the JSON
// shapes of modules/accounting/src/importing.ts, written by hand (TD35).
import { ApiError, authHeaders, newKey, plainWords, request } from "./api.ts"

export interface Import {
  readonly id: string
  readonly ledgerId: string
  readonly filename: string
  readonly kind: "pdf" | "xlsx" | "xls" | "csv"
  readonly sha256: string
  readonly uploadedBy: string
  readonly status: "pending" | "ready" | "failed"
  readonly error: string | null
  readonly droppedRows: number
}

export interface DraftFields {
  readonly date: string
  readonly description: string
  // Paise, positive.
  readonly amount: number
  readonly direction: "in" | "out"
  readonly category: string
  readonly payer: string | null
  readonly among: ReadonlyArray<string>
  readonly receivedBy: string | null
}

export interface Draft {
  readonly id: string
  readonly ledgerId: string
  readonly importId: string | null
  readonly status: "pending" | "approved" | "rejected" | "withdrawn"
  readonly version: number
  readonly fields: DraftFields
  readonly counterparty: string
  readonly confidence: number | null
  readonly entryId: string | null
}

// Uploads a file (a PDF or a spreadsheet) as a form, so the browser streams it.
const upload = async (ledgerId: string, file: File): Promise<Import> => {
  const form = new FormData()
  form.append("file", file, file.name)
  const response = await fetch(`/v1/ledgers/${ledgerId}/imports`, {
    method: "POST",
    headers: { accept: "application/json", "idempotency-key": newKey(), ...(await authHeaders()) },
    credentials: "same-origin",
    body: form,
  })
  const text = await response.text()
  const json: unknown = text === "" ? null : JSON.parse(text)
  if (!response.ok) throw new ApiError(plainWords(response.status, json), response.status)
  return json as Import
}

export const importApi = {
  upload,
  imports: (ledgerId: string) => request<ReadonlyArray<Import>>("GET", `/v1/ledgers/${ledgerId}/imports`),
  drafts: (ledgerId: string) => request<ReadonlyArray<Draft>>("GET", `/v1/ledgers/${ledgerId}/drafts`),
  edit: (ledgerId: string, draft: Draft, fields: DraftFields) =>
    request<Draft>("PATCH", `/v1/ledgers/${ledgerId}/drafts/${draft.id}`, { version: draft.version, fields }),
  accept: (ledgerId: string, draftId: string) =>
    request<{ readonly draft: Draft }>("POST", `/v1/ledgers/${ledgerId}/drafts/${draftId}/accept`),
  discard: (ledgerId: string, draftId: string) =>
    request<Draft>("POST", `/v1/ledgers/${ledgerId}/drafts/${draftId}/discard`),
}
