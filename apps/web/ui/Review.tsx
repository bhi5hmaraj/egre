// Reviewing imported rows (D9, D39, D83): a compact table with one row per
// draft, bulk edits for the rows checked, and a drawer to change one row and
// walk the list. Nothing is recorded until a person accepts a row. "Not
// event money" is draft.discard; those rows stay visible in their own list.
//
// Keyboard, while focus is on a row: ↑/↓ or j/k move, x checks, Enter
// opens the drawer, a accepts. In the drawer, Esc closes it.
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react"
import type { Member } from "./api.ts"
import { type Draft, type DraftFields, type Import, importApi } from "./importApi.ts"
import { parseRupees, rupeesInput, signedRupees } from "./money.ts"
import {
  categories,
  CategoryChip,
  ErrorText,
  messageOf,
  type Names,
  namesOf,
  shortDate,
  Spinner,
  useAction,
} from "./shared.tsx"

// Below this, the reader was unsure: the row says "Check this".
const unsure = 0.6

const isUnsure = (draft: Draft) => draft.confidence !== null && draft.confidence < unsure

const labelOf = (draft: Draft) => draft.fields.description || "this row"

// A validation message of our own, shown as it is.
class Invalid extends Error {}

const errorText = (error: unknown): string => (error instanceof Invalid ? error.message : messageOf(error))

// ---------------------------------------------------------------------------
// The files being read, and how far their review has got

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

export const ImportStrips = (props: { readonly imports: ReadonlyArray<Import>; readonly drafts: ReadonlyArray<Draft> }) => {
  const seconds = useReadingSeconds(props.imports)
  if (props.imports.length === 0) return null
  return (
    <ul className="imports" aria-label="Imported files">
      {[...props.imports].reverse().map((item) => {
        const mine = props.drafts.filter((d) => d.importId === item.id)
        const reviewed = mine.filter((d) => d.status !== "pending").length
        const skipped = item.droppedRows > 0 ? `, ${item.droppedRows} skipped` : ""
        return (
          <li key={item.id} className="import-strip">
            <span className="import-name">{item.filename}</span>
            {item.status === "pending" ? (
              <span className="reading">
                <Spinner /> Reading… {seconds(item.id)}s
              </span>
            ) : item.status === "failed" ? (
              <span className="warn-text">{item.error ?? "Could not be read."}</span>
            ) : mine.length === 0 ? (
              <span className="muted">No rows found{skipped}</span>
            ) : (
              <>
                <span className="muted">
                  {mine.length} rows{skipped}
                </span>
                <span className="import-progress">
                  <span>{reviewed === mine.length ? `All ${mine.length} reviewed` : `${reviewed} of ${mine.length} reviewed`}</span>
                  <span className="meter" aria-hidden="true">
                    <span style={{ width: `${Math.round((reviewed / mine.length) * 100)}%` }} />
                  </span>
                </span>
              </>
            )}
          </li>
        )
      })}
    </ul>
  )
}

// ---------------------------------------------------------------------------
// What a row shows

const whoOf = (draft: Draft, name: Names): string => {
  const { fields } = draft
  if (fields.direction === "in") return fields.payer === null ? "From someone" : `From ${name(fields.payer)}`
  return fields.payer === null ? "Choose who paid" : name(fields.payer)
}

const splitOf = (draft: Draft, members: ReadonlyArray<Member>, name: Names): string => {
  const { among, direction } = draft.fields
  if (direction === "in") return "—"
  if (among.length === 0) return "No one"
  if (among.length === members.length) return "Everyone"
  if (among.length === 1) return name(among[0]!)
  return `${among.length} people`
}

const Amount = (props: { readonly paise: number; readonly direction: "in" | "out" }) => (
  <span className={props.direction === "out" ? "amount out" : "amount in"}>{signedRupees(props.paise, props.direction)}</span>
)

const CheckIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8">
    <path d="M3.5 8.5l3 3 6-7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)

const CloseIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6">
    <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
  </svg>
)

// ---------------------------------------------------------------------------
// The drawer: one draft, all its fields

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

const typing = (target: EventTarget) =>
  target instanceof HTMLElement && target.closest("input, select, textarea") !== null

const Chips = (props: { readonly label: string; readonly children: ReactNode }) => (
  <div className="field">
    <span className="field-label" id={`chips-${props.label}`}>
      {props.label}
    </span>
    <div className="chips" role="group" aria-labelledby={`chips-${props.label}`}>
      {props.children}
    </div>
  </div>
)

const DraftDrawer = (props: {
  readonly ledgerId: string
  readonly draft: Draft
  readonly members: ReadonlyArray<Member>
  readonly position: number
  readonly total: number
  readonly saved: boolean
  readonly onSaved: (draft: Draft) => void
  readonly onEdit: () => void
  readonly onMove: (delta: -1 | 1) => void
  readonly onClose: () => void
  readonly onDecided: (posted: boolean) => void
}) => {
  const { draft, members } = props
  const [editing, setEditing] = useState(() => editingOf(draft))
  const [choosing, setChoosing] = useState(false)
  const { busy, error, setError, run } = useAction()
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus(), [])

  const fields = editing.fields
  const set = (change: Partial<DraftFields>) => {
    props.onEdit()
    setEditing({ ...editing, fields: { ...fields, ...change } })
  }

  // Saves the changes, if any. False when they are not valid yet.
  const save = async (): Promise<boolean> => {
    const next = fieldsOf(editing)
    if (typeof next === "string") throw new Invalid(next)
    if (same(next, draft.fields)) return true
    props.onSaved(await importApi.edit(props.ledgerId, draft, next))
    return true
  }

  const act = (then: () => Promise<void> | void) =>
    void run(async () => {
      try {
        await save()
      } catch (e) {
        setError(errorText(e))
        return
      }
      await then()
    })

  const move = (delta: -1 | 1) => act(() => props.onMove(delta))
  const close = () => act(props.onClose)
  const accept = () =>
    act(async () => {
      await importApi.accept(props.ledgerId, draft.id)
      props.onDecided(true)
    })
  const discard = () =>
    void run(async () => {
      await importApi.discard(props.ledgerId, draft.id)
      props.onDecided(false)
    })

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault()
      close()
    } else if (!typing(event.target) && (event.key === "j" || event.key === "k")) {
      event.preventDefault()
      move(event.key === "j" ? 1 : -1)
    }
  }

  const memberSelect = (label: string, value: string | null, onChange: (id: string | null) => void) => (
    <label className="field">
      <span className="field-label">{label}</span>
      <select value={value ?? ""} onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)}>
        <option value="">Choose…</option>
        {members.map((m) => (
          <option key={m.id} value={m.id}>
            {m.displayName}
          </option>
        ))}
      </select>
    </label>
  )

  const everyone = fields.among.length === members.length
  const out = fields.direction === "out"

  return (
    <div className="drawer" role="dialog" aria-label="Edit draft" onKeyDown={onKeyDown}>
      <header className="drawer-head">
        <div className="drawer-title">
          <h2 ref={heading} tabIndex={-1}>
            {fields.description || "Untitled"}
          </h2>
          <span className="muted small">
            {shortDate(fields.date)} · <Amount paise={draft.fields.amount} direction={draft.fields.direction} />
          </span>
        </div>
        <button type="button" className="icon-button" aria-label="Close" onClick={close} disabled={busy}>
          <CloseIcon />
        </button>
      </header>

      <div className="drawer-body">
        <div className="bank-line">
          <span className="muted small">Bank line</span>
          <span>{draft.counterparty === "" ? "None" : draft.counterparty}</span>
          {isUnsure(draft) && <span className="chip warn">Check this</span>}
        </div>

        <div className="field-row">
          <label className="field">
            <span className="field-label">Date</span>
            <input type="date" value={fields.date} onChange={(e) => set({ date: e.target.value })} />
          </label>
          <label className="field">
            <span className="field-label">Amount (₹)</span>
            <input
              value={editing.amountText}
              inputMode="decimal"
              className="money-input"
              onChange={(e) => {
                props.onEdit()
                setEditing({ ...editing, amountText: e.target.value })
              }}
            />
          </label>
        </div>

        <label className="field">
          <span className="field-label">What was it?</span>
          <input value={fields.description} onChange={(e) => set({ description: e.target.value })} />
        </label>

        <Chips label="Money">
          <button type="button" className="seg" aria-pressed={out} onClick={() => set({ direction: "out" })}>
            Money out
          </button>
          <button type="button" className="seg" aria-pressed={!out} onClick={() => set({ direction: "in" })}>
            Money in
          </button>
        </Chips>

        {out ? (
          memberSelect("Paid by", fields.payer, (payer) => set({ payer }))
        ) : (
          <div className="field-row">
            {memberSelect("From", fields.payer, (payer) => set({ payer }))}
            {memberSelect("Received by", fields.receivedBy, (receivedBy) => set({ receivedBy }))}
          </div>
        )}

        {out && (
          <Chips label="Category">
            {[...new Set([...categories, fields.category])].map((c) => (
              <button
                key={c}
                type="button"
                className="chip-button"
                aria-pressed={fields.category === c}
                onClick={() => set({ category: c })}
              >
                {c}
              </button>
            ))}
          </Chips>
        )}

        {out && (
          <Chips label="Split">
            <button
              type="button"
              className="seg"
              aria-pressed={everyone && !choosing}
              onClick={() => {
                setChoosing(false)
                set({ among: members.map((m) => m.id) })
              }}
            >
              Everyone ({members.length})
            </button>
            <button type="button" className="seg" aria-pressed={!everyone || choosing} onClick={() => setChoosing(true)}>
              Choose people
            </button>
          </Chips>
        )}
        {out && (!everyone || choosing) && (
          <div className="chips" role="group" aria-label="Split among">
            {members.map((m) => {
              const on = fields.among.includes(m.id)
              return (
                <button
                  key={m.id}
                  type="button"
                  className="chip-button"
                  aria-pressed={on}
                  onClick={() => set({ among: on ? fields.among.filter((id) => id !== m.id) : [...fields.among, m.id] })}
                >
                  {m.displayName}
                </button>
              )
            })}
          </div>
        )}

        <ErrorText error={error} />
        <p className="quiet" role="status">
          {props.saved ? "Saved" : ""}
        </p>
      </div>

      <footer className="drawer-foot">
        <div className="row">
          <button type="button" className="primary" onClick={accept} disabled={busy}>
            Accept
          </button>
          <button type="button" onClick={discard} disabled={busy}>
            Not event money
          </button>
        </div>
        <div className="row drawer-nav">
          <span className="muted small">
            {props.position + 1} of {props.total}
          </span>
          <button type="button" onClick={() => move(-1)} disabled={busy || props.position === 0}>
            Previous
          </button>
          <button type="button" onClick={() => move(1)} disabled={busy || props.position >= props.total - 1}>
            Next
          </button>
        </div>
      </footer>
    </div>
  )
}

// ---------------------------------------------------------------------------
// The bulk bar: what to do with the rows checked

const BulkBar = (props: {
  readonly count: number
  readonly members: ReadonlyArray<Member>
  readonly busy: string | undefined
  readonly onCategory: (category: string) => void
  readonly onPayer: (memberId: string) => void
  readonly onSplit: (among: ReadonlyArray<string>) => void
  readonly onDiscard: () => void
  readonly onAccept: () => void
}) => {
  const [choosing, setChoosing] = useState<ReadonlySet<string> | undefined>(undefined)
  const disabled = props.busy !== undefined
  return (
    <div className="bulk" role="region" aria-label="Selected rows">
      <div className="bulk-row">
        <strong>{props.count} selected</strong>
        <select
          aria-label="Category for selected"
          value=""
          disabled={disabled}
          onChange={(e) => e.target.value !== "" && props.onCategory(e.target.value)}
        >
          <option value="">Category…</option>
          {categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <select
          aria-label="Paid by for selected"
          value=""
          disabled={disabled}
          onChange={(e) => e.target.value !== "" && props.onPayer(e.target.value)}
        >
          <option value="">Paid by…</option>
          {props.members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.displayName}
            </option>
          ))}
        </select>
        <select
          aria-label="Split for selected"
          value=""
          disabled={disabled}
          onChange={(e) => {
            if (e.target.value === "everyone") props.onSplit(props.members.map((m) => m.id))
            if (e.target.value === "choose") setChoosing(new Set())
          }}
        >
          <option value="">Split…</option>
          <option value="everyone">Everyone ({props.members.length})</option>
          <option value="choose">Choose people…</option>
        </select>
        <span className="grow-space" />
        {props.busy !== undefined && (
          <span className="reading" role="status">
            <Spinner /> {props.busy}
          </span>
        )}
        <button type="button" onClick={props.onDiscard} disabled={disabled}>
          Not event money
        </button>
        <button type="button" className="primary" onClick={props.onAccept} disabled={disabled}>
          Accept {props.count}
        </button>
      </div>
      {choosing !== undefined && (
        <div className="bulk-row">
          <div className="chips" role="group" aria-label="Split selected among">
            {props.members.map((m) => {
              const on = choosing.has(m.id)
              return (
                <button
                  key={m.id}
                  type="button"
                  className="chip-button"
                  aria-pressed={on}
                  onClick={() => {
                    const next = new Set(choosing)
                    if (on) next.delete(m.id)
                    else next.add(m.id)
                    setChoosing(next)
                  }}
                >
                  {m.displayName}
                </button>
              )
            })}
          </div>
          <button
            type="button"
            className="primary"
            disabled={choosing.size === 0 || disabled}
            onClick={() => {
              props.onSplit(props.members.filter((m) => choosing.has(m.id)).map((m) => m.id))
              setChoosing(undefined)
            }}
          >
            Split among {choosing.size}
          </button>
          <button type="button" onClick={() => setChoosing(undefined)}>
            Cancel
          </button>
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// The table of drafts to review

export const ReviewTable = (props: {
  readonly ledgerId: string
  readonly members: ReadonlyArray<Member>
  // Pending drafts that match the search, in the order they were made.
  readonly drafts: ReadonlyArray<Draft>
  readonly searching: boolean
  readonly onClearSearch: () => void
  // After a change: reload the drafts, and the money too if a row was posted.
  readonly onChanged: (posted: boolean) => void
}) => {
  const { ledgerId, members } = props
  const name = namesOf(members)
  // The newest version of each draft this page has saved, until the list
  // reloads with it: the next edit must send it (draft.edit checks it).
  const [fresh, setFresh] = useState<Record<string, Draft>>({})
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set())
  const [focused, setFocused] = useState<string | undefined>(undefined)
  const [openId, setOpenId] = useState<string | undefined>(undefined)
  const [saved, setSaved] = useState(false)
  const [progress, setProgress] = useState<string | undefined>(undefined)
  const [error, setError] = useState<string | undefined>(undefined)
  const rowRefs = useRef(new Map<string, HTMLTableRowElement>())

  const rows = props.drafts.map((d) => {
    const newer = fresh[d.id]
    return newer !== undefined && newer.version > d.version ? newer : d
  })
  const selected = rows.filter((d) => checked.has(d.id))
  const openIndex = rows.findIndex((d) => d.id === openId)
  const open = openIndex === -1 ? undefined : rows[openIndex]
  const tabStop = rows.some((d) => d.id === focused) ? focused : rows[0]?.id

  const toggle = (id: string) =>
    setChecked((s) => {
      const next = new Set(s)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const focusRow = (index: number) => {
    const row = rows[index]
    if (row === undefined) return
    setFocused(row.id)
    rowRefs.current.get(row.id)?.focus()
  }

  const openRow = (id: string) => {
    setSaved(false)
    setFocused(id)
    setOpenId(id)
  }

  const closeDrawer = () => {
    const id = openId
    setOpenId(undefined)
    if (id !== undefined) rowRefs.current.get(id)?.focus()
  }

  // Runs `op` on each draft, one after another. On a failure it stops and
  // says which row and why; the rows not done stay checked. True when all
  // were done.
  const runEach = async (
    list: ReadonlyArray<Draft>,
    verb: "Saving" | "Accepting" | "Moving",
    op: (draft: Draft) => Promise<void>,
  ): Promise<boolean> => {
    // Accepted and moved rows leave the list; edited ones stay checked.
    const leaves = verb !== "Saving"
    setError(undefined)
    let done = 0
    try {
      for (const draft of list) {
        setProgress(list.length > 1 ? `${verb} ${done + 1} of ${list.length}…` : `${verb}…`)
        try {
          await op(draft)
        } catch (e) {
          setError(`${labelOf(draft)}: ${errorText(e)}`)
          return false
        }
        done += 1
        if (leaves) {
          setChecked((s) => {
            const next = new Set(s)
            next.delete(draft.id)
            return next
          })
        }
      }
      return true
    } finally {
      setProgress(undefined)
      if (done > 0) props.onChanged(verb === "Accepting")
    }
  }

  const editEach = (change: (fields: DraftFields) => DraftFields) =>
    void runEach(selected, "Saving", async (draft) => {
      const next = change(draft.fields)
      if (same(next, draft.fields)) return
      const updated = await importApi.edit(ledgerId, draft, next)
      setFresh((f) => ({ ...f, [draft.id]: updated }))
    })

  const acceptEach = (list: ReadonlyArray<Draft>) =>
    runEach(list, "Accepting", (draft) => importApi.accept(ledgerId, draft.id).then(() => undefined))

  const discardEach = (list: ReadonlyArray<Draft>) =>
    runEach(list, "Moving", (draft) => importApi.discard(ledgerId, draft.id).then(() => undefined))

  // Accepts one row from the table; focus goes on to the next row.
  const acceptRow = (draft: Draft, index: number) => {
    const next = rows[index + 1] ?? rows[index - 1]
    void acceptEach([draft]).then((done) => {
      if (done && next !== undefined) {
        setFocused(next.id)
        rowRefs.current.get(next.id)?.focus()
      }
    })
  }

  const onRowKey = (event: KeyboardEvent<HTMLTableRowElement>, draft: Draft, index: number) => {
    const target = event.target as HTMLElement
    const onRow = target === event.currentTarget
    const onCheck = target instanceof HTMLInputElement && target.type === "checkbox"
    if (!onRow && !onCheck) return
    const key = event.key
    if (key === "ArrowDown" || key === "j") focusRow(index + 1)
    else if (key === "ArrowUp" || key === "k") focusRow(index - 1)
    else if (key === "x") toggle(draft.id)
    else if (key === "Enter") openRow(draft.id)
    else if (key === "a") acceptRow(draft, index)
    else return
    event.preventDefault()
  }

  const allChecked = rows.length > 0 && selected.length === rows.length
  const someChecked = selected.length > 0 && !allChecked

  if (rows.length === 0) {
    return props.searching ? (
      <div className="empty">
        <p>No rows to review match your search.</p>
        <button type="button" onClick={props.onClearSearch}>
          Clear search
        </button>
      </div>
    ) : (
      <div className="empty">
        <p>Nothing to review. Import a bank statement, receipt or invoice to draft entries.</p>
        <p className="muted small">PDF, Excel or CSV. Nothing is recorded until you accept it.</p>
      </div>
    )
  }

  return (
    <div className={open === undefined ? "review" : "review with-drawer"}>
      <div className="review-main">
        {selected.length > 0 && (
          <BulkBar
            count={selected.length}
            members={members}
            busy={progress}
            onCategory={(category) => editEach((f) => ({ ...f, category }))}
            onPayer={(payer) => editEach((f) => ({ ...f, payer }))}
            onSplit={(among) => editEach((f) => (f.direction === "out" ? { ...f, among } : f))}
            onDiscard={() => void discardEach(selected)}
            onAccept={() => void acceptEach(selected)}
          />
        )}
        {selected.length === 0 && progress !== undefined && (
          <p className="reading" role="status">
            <Spinner /> {progress}
          </p>
        )}
        <ErrorText error={error} />
        <div className="table-panel">
          <table className="grid drafts">
            <thead>
              <tr>
                <th scope="col" className="col-check">
                  <label className="check-hit">
                    <input
                      type="checkbox"
                      aria-label="Select all rows"
                      checked={allChecked}
                      ref={(el) => {
                        if (el !== null) el.indeterminate = someChecked
                      }}
                      onChange={() => setChecked(allChecked ? new Set() : new Set(rows.map((d) => d.id)))}
                    />
                    <span className="phone-only">Select all</span>
                  </label>
                </th>
                <th scope="col" className="col-date">
                  Date
                </th>
                <th scope="col" className="col-what">
                  What
                </th>
                <th scope="col" className="col-cat">
                  Category
                </th>
                <th scope="col" className="col-who">
                  Paid by
                </th>
                <th scope="col" className="col-split">
                  Split
                </th>
                <th scope="col" className="col-amount">
                  Amount
                </th>
                <th scope="col" className="col-act">
                  <span className="sr-only">Accept</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((draft, index) => {
                const { fields } = draft
                const label = labelOf(draft)
                const classes = [
                  "draft",
                  isUnsure(draft) ? "unsure" : "",
                  checked.has(draft.id) ? "selected" : "",
                  draft.id === openId ? "open" : "",
                ]
                return (
                  <tr
                    key={draft.id}
                    ref={(el) => {
                      if (el === null) rowRefs.current.delete(draft.id)
                      else rowRefs.current.set(draft.id, el)
                    }}
                    className={classes.filter((c) => c !== "").join(" ")}
                    tabIndex={draft.id === tabStop ? 0 : -1}
                    onFocus={(e) => e.target === e.currentTarget && setFocused(draft.id)}
                    onKeyDown={(e) => onRowKey(e, draft, index)}
                    onClick={(e) => {
                      if ((e.target as HTMLElement).closest("input, button, label") === null) openRow(draft.id)
                    }}
                  >
                    <td className="col-check">
                      <label className="check-hit">
                        <input
                          type="checkbox"
                          aria-label={`Select ${label}`}
                          checked={checked.has(draft.id)}
                          onChange={() => toggle(draft.id)}
                        />
                      </label>
                    </td>
                    <td className="col-date">{shortDate(fields.date)}</td>
                    <td className="col-what">
                      <div className="what">
                        <span className="what-text">{fields.description || "Untitled"}</span>
                        {isUnsure(draft) && <span className="chip warn">Check this</span>}
                      </div>
                      <div className="sub wide-only">{draft.counterparty}</div>
                      <div className="sub phone-only">
                        {shortDate(fields.date)} · {fields.direction === "out" ? fields.category : "Money in"} ·{" "}
                        {whoOf(draft, name)}
                      </div>
                    </td>
                    <td className="col-cat">
                      {fields.direction === "out" ? <CategoryChip category={fields.category} /> : <span className="muted">Money in</span>}
                    </td>
                    <td className={fields.payer === null ? "col-who warn-text" : "col-who"}>{whoOf(draft, name)}</td>
                    <td className="col-split">{splitOf(draft, members, name)}</td>
                    <td className="col-amount">
                      <Amount paise={fields.amount} direction={fields.direction} />
                    </td>
                    <td className="col-act">
                      <button
                        type="button"
                        className="icon-button accept"
                        aria-label={`Accept ${label}`}
                        disabled={progress !== undefined}
                        onClick={() => acceptRow(draft, index)}
                      >
                        <CheckIcon />
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <p className="hint wide-only" aria-hidden="true">
          <kbd>↑</kbd>
          <kbd>↓</kbd> move · <kbd>x</kbd> select · <kbd>enter</kbd> edit · <kbd>a</kbd> accept
        </p>
      </div>
      {open !== undefined && (
        <DraftDrawer
          key={open.id}
          ledgerId={ledgerId}
          draft={open}
          members={members}
          position={openIndex}
          total={rows.length}
          saved={saved}
          onSaved={(draft) => {
            setFresh((f) => ({ ...f, [draft.id]: draft }))
            setSaved(true)
            props.onChanged(false)
          }}
          onEdit={() => setSaved(false)}
          onMove={(delta) => {
            const next = rows[openIndex + delta]
            if (next !== undefined) {
              setFocused(next.id)
              setOpenId(next.id)
            }
          }}
          onClose={closeDrawer}
          onDecided={(posted) => {
            const next = rows[openIndex + 1] ?? rows[openIndex - 1]
            setSaved(false)
            setOpenId(next?.id)
            if (next !== undefined) setFocused(next.id)
            props.onChanged(posted)
          }}
        />
      )}
    </div>
  )
}
