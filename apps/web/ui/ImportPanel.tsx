// Import (D9, D39, D80): upload a bank statement, receipt or invoice as a
// PDF, an Excel file or a CSV file; the app reads its rows in the
// background and drafts one entry per row.
// The organizer checks each draft, changes what is wrong, and accepts or
// discards it. Nothing is recorded until they accept. Rows the reader was
// unsure of are highlighted. Only organizers and treasurers see this panel.
import { type FormEvent, useEffect, useRef, useState } from "react"
import type { Member } from "./api.ts"
import { type Draft, type DraftFields, type Import, importApi } from "./importApi.ts"
import { formatRupees, parseRupees, rupeesInput } from "./money.ts"
import { ErrorText, messageOf, Spinner, useAction, useLoad } from "./shared.tsx"

// The files AI import reads (D80): by extension, and by media type for
// pickers that filter by type.
const acceptedFiles = [
  ".pdf",
  ".xls",
  ".xlsx",
  ".csv",
  "application/pdf",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/csv",
].join(",")

const categories = ["Food", "Accommodation", "Travel", "Activities", "Supplies", "Other"] as const

// Below this, the reader was unsure: the row is highlighted.
const unsure = 0.6

// A draft as the person is editing it: the amount as typed.
interface Editing {
  readonly fields: DraftFields
  readonly amountText: string
}

const editingOf = (draft: Draft): Editing => ({ fields: draft.fields, amountText: rupeesInput(draft.fields.amount) })

// The fields to send, or why they cannot be sent.
const fieldsOf = (editing: Editing): DraftFields | string => {
  const amount = parseRupees(editing.amountText)
  if (amount === undefined || amount <= 0) return "Enter the amount in rupees, such as 3000 or 450.50."
  if (editing.fields.description.trim() === "") return "Say what it was for."
  return { ...editing.fields, amount, description: editing.fields.description.trim() }
}

const same = (a: DraftFields, b: DraftFields) => JSON.stringify(a) === JSON.stringify(b)

// How long a file has been reading, counted from when this page first saw
// it pending. Ticks every second while any file is reading.
const useReadingSeconds = (imports: ReadonlyArray<Import>): ((id: string) => number) => {
  const [since, setSince] = useState<Record<string, number>>({})
  const [now, setNow] = useState(() => Date.now())
  const reading = imports.filter((i) => i.status === "pending").map((i) => i.id)
  const key = reading.join(",")
  useEffect(() => {
    if (reading.length === 0) return
    setSince((s) => {
      const next = { ...s }
      for (const id of reading) next[id] ??= Date.now()
      return next
    })
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return (id) => Math.max(0, Math.round((now - (since[id] ?? now)) / 1000))
}

const statusOf = (item: Import, drafts: ReadonlyArray<Draft>): string => {
  if (item.status === "pending") return "Reading…"
  if (item.status === "failed") return item.error ?? "Could not be read."
  const mine = drafts.filter((d) => d.importId === item.id)
  const left = mine.filter((d) => d.status === "pending").length
  const skipped = item.droppedRows > 0 ? `, ${item.droppedRows} skipped` : ""
  return `${mine.length} rows${skipped}; ${left === 0 ? "all reviewed" : `${left} to review`}`
}

const DraftRow = (props: {
  readonly draft: Draft
  readonly editing: Editing
  readonly members: ReadonlyArray<Member>
  readonly checked: boolean
  readonly busy: boolean
  readonly error: string | undefined
  readonly onChange: (editing: Editing) => void
  readonly onCheck: (checked: boolean) => void
  readonly onAccept: () => void
  readonly onDiscard: () => void
}) => {
  const { draft, editing, members } = props
  const fields = editing.fields
  const set = (change: Partial<DraftFields>) => props.onChange({ ...editing, fields: { ...fields, ...change } })
  const low = draft.confidence !== null && draft.confidence < unsure
  const label = fields.description || "draft"
  const memberSelect = (value: string | null, onChange: (id: string | null) => void, aria: string) => (
    <select value={value ?? ""} onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)} aria-label={aria}>
      <option value="">Choose…</option>
      {members.map((m) => (
        <option key={m.id} value={m.id}>
          {m.displayName}
        </option>
      ))}
    </select>
  )
  return (
    <li className={low ? "draft unsure" : "draft"} aria-label={`Draft ${label}`}>
      <div className="row wrap">
        <label className="check">
          <input
            type="checkbox"
            checked={props.checked}
            onChange={(e) => props.onCheck(e.target.checked)}
            aria-label={`Check ${label}`}
          />
        </label>
        <span className="muted small grow">
          {draft.counterparty === "" ? "No counterparty" : draft.counterparty}
          {low && <span className="tag warn">Check this</span>}
        </span>
      </div>
      <div className="draft-grid">
        <label>
          Date
          <input type="date" value={fields.date} onChange={(e) => set({ date: e.target.value })} />
        </label>
        <label className="wide-field">
          What was it?
          <input value={fields.description} onChange={(e) => set({ description: e.target.value })} aria-label="Description" />
        </label>
        <label>
          Amount (₹)
          <input
            value={editing.amountText}
            onChange={(e) => props.onChange({ ...editing, amountText: e.target.value })}
            inputMode="decimal"
            aria-label="Amount"
          />
        </label>
        <label>
          Money
          <select
            value={fields.direction}
            onChange={(e) => set({ direction: e.target.value === "in" ? "in" : "out" })}
            aria-label="Direction"
          >
            <option value="out">Paid out</option>
            <option value="in">Came in</option>
          </select>
        </label>
        <label>
          {fields.direction === "out" ? "Paid by" : "From"}
          {memberSelect(fields.payer, (payer) => set({ payer }), "Payer")}
        </label>
        {fields.direction === "out" ? (
          <label>
            Category
            <select value={fields.category} onChange={(e) => set({ category: e.target.value })} aria-label="Category">
              {[...new Set([...categories, fields.category])].map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label>
            Received by
            {memberSelect(fields.receivedBy, (receivedBy) => set({ receivedBy }), "Received by")}
          </label>
        )}
      </div>
      {fields.direction === "out" && (
        <details className="split-among">
          <summary>
            Split equally among {fields.among.length} of {members.length}
          </summary>
          <ul className="list split">
            {members.map((m) => (
              <li key={m.id}>
                <label>
                  <input
                    type="checkbox"
                    checked={fields.among.includes(m.id)}
                    onChange={(e) =>
                      set({
                        among: e.target.checked ? [...fields.among, m.id] : fields.among.filter((id) => id !== m.id),
                      })}
                  />
                  {m.displayName}
                </label>
              </li>
            ))}
          </ul>
        </details>
      )}
      <ErrorText error={props.error} />
      <div className="row">
        <button type="button" className="primary" onClick={props.onAccept} disabled={props.busy}>
          Accept
        </button>
        <button type="button" onClick={props.onDiscard} disabled={props.busy}>
          Discard
        </button>
      </div>
    </li>
  )
}

export const ImportPanel = (props: {
  readonly ledgerId: string
  readonly members: ReadonlyArray<Member>
  // After a draft is accepted: the balances and entries changed.
  readonly onAccepted: () => void
  // Whenever the drafts are loaded again: the page counts those to review.
  readonly onDraftsChanged?: () => void
}) => {
  const { ledgerId } = props
  const [imports, reloadImports] = useLoad(() => importApi.imports(ledgerId), [ledgerId])
  const [drafts, reloadDrafts] = useLoad(() => importApi.drafts(ledgerId), [ledgerId])
  const [editing, setEditing] = useState<Record<string, Editing>>({})
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set())
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})
  const fileInput = useRef<HTMLInputElement>(null)
  const uploading = useAction()
  const deciding = useAction()

  // While a file is being read, look again every 2 seconds.
  const reading = imports.state === "ready" && imports.value.some((i) => i.status === "pending")
  useEffect(() => {
    if (!reading) return
    const timer = setInterval(() => {
      reloadImports()
      reloadDrafts()
    }, 2000)
    return () => clearInterval(timer)
  }, [reading, reloadImports, reloadDrafts])

  const { onDraftsChanged } = props
  useEffect(() => {
    if (drafts.state === "ready") onDraftsChanged?.()
  }, [drafts, onDraftsChanged])

  const readingSeconds = useReadingSeconds(imports.state === "ready" ? imports.value : [])

  // Organizers and treasurers only: hide the panel from everyone else.
  if (imports.state === "failed" && imports.status === 403) return null

  const allDrafts = drafts.state === "ready" ? drafts.value : []
  const pending = allDrafts.filter((d) => d.status === "pending")
  const editingFor = (draft: Draft) => editing[draft.id] ?? editingOf(draft)

  const upload = (event: FormEvent) => {
    event.preventDefault()
    const file = fileInput.current?.files?.[0]
    if (file === undefined) {
      uploading.setError("Choose a file first.")
      return
    }
    void uploading.run(async () => {
      await importApi.upload(ledgerId, file)
      if (fileInput.current !== null) fileInput.current.value = ""
      reloadImports()
    })
  }

  // Saves the person's changes, if any, then accepts. Returns whether it posted.
  const acceptOne = async (draft: Draft): Promise<boolean> => {
    const fields = fieldsOf(editingFor(draft))
    try {
      if (typeof fields === "string") throw new Error(fields)
      if (!same(fields, draft.fields)) await importApi.edit(ledgerId, draft, fields)
      await importApi.accept(ledgerId, draft.id)
      setRowErrors((e) => ({ ...e, [draft.id]: "" }))
      return true
    } catch (error) {
      const message = error instanceof Error && !("status" in error) ? error.message : messageOf(error)
      setRowErrors((e) => ({ ...e, [draft.id]: message }))
      return false
    }
  }

  const afterDeciding = (posted: boolean) => {
    reloadDrafts()
    reloadImports()
    if (posted) props.onAccepted()
  }

  const accept = (draft: Draft) =>
    void deciding.run(async () => {
      afterDeciding(await acceptOne(draft))
    })

  const acceptChecked = () =>
    void deciding.run(async () => {
      let posted = false
      for (const draft of pending.filter((d) => checked.has(d.id))) posted = (await acceptOne(draft)) || posted
      setChecked(new Set())
      afterDeciding(posted)
    })

  const discard = (draft: Draft) =>
    void deciding.run(async () => {
      await importApi.discard(ledgerId, draft.id)
      afterDeciding(false)
    })

  return (
    <section className="card" aria-label="Import">
      <header className="card-head">
        <h2>Import</h2>
      </header>
      <form className="row wrap" onSubmit={upload} aria-label="Upload a file">
        <input ref={fileInput} type="file" accept={acceptedFiles} aria-label="File to import" className="grow" />
        <button type="submit" disabled={uploading.busy}>
          {uploading.busy ? (
            <>
              <Spinner /> Uploading…
            </>
          ) : (
            "Upload"
          )}
        </button>
      </form>
      <p className="muted small">
        A bank statement (PDF, Excel or CSV), receipt or invoice. Each row becomes a draft below; nothing is recorded
        until you accept it.
      </p>
      <ErrorText error={uploading.error} />

      {imports.state === "ready" && imports.value.length > 0 && (
        <ul className="list imports">
          {imports.value.map((item) => (
            <li key={item.id} className="balance-row">
              <span>{item.filename}</span>
              {item.status === "pending" ? (
                <span className="muted small reading">
                  <Spinner /> Reading with AI… {readingSeconds(item.id)}s
                </span>
              ) : (
                <span className={item.status === "failed" ? "small warn-text" : "muted small"}>
                  {statusOf(item, allDrafts)}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      {pending.length > 0 && (
        <>
          <div className="card-head">
            <h3>To review ({pending.length})</h3>
            <button type="button" className="primary" onClick={acceptChecked} disabled={deciding.busy || checked.size === 0}>
              Accept all checked
            </button>
          </div>
          <ul className="list drafts">
            {pending.map((draft) => (
              <DraftRow
                key={draft.id}
                draft={draft}
                editing={editingFor(draft)}
                members={props.members}
                checked={checked.has(draft.id)}
                busy={deciding.busy}
                error={rowErrors[draft.id] || undefined}
                onChange={(next) => setEditing({ ...editing, [draft.id]: next })}
                onCheck={(on) => {
                  const next = new Set(checked)
                  if (on) next.add(draft.id)
                  else next.delete(draft.id)
                  setChecked(next)
                }}
                onAccept={() => accept(draft)}
                onDiscard={() => discard(draft)}
              />
            ))}
          </ul>
          <p className="muted small">
            Total to review: {formatRupees(pending.reduce((sum, d) => sum + d.fields.amount, 0))}
          </p>
        </>
      )}
      <ErrorText error={deciding.error} />
    </section>
  )
}
