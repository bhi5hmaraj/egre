// The Expenses tab (D83): what is recorded, the drafts to review, and the
// rows marked "Not event money", one at a time, with a search over all three.
import { type FormEvent, type KeyboardEvent, useRef, useState } from "react"
import type { Entry, Member } from "./api.ts"
import type { Draft, Import } from "./importApi.ts"
import { formatRupees, rupeesInput, signedRupees } from "./money.ts"
import { ImportStrips, ReviewTable } from "./Review.tsx"
import { CategoryChip, ErrorText, type Loaded, type Names, namesOf, shortDate, Skeleton, useAction } from "./shared.tsx"

export type ExpensesView = "recorded" | "review" | "discarded"

// ---------------------------------------------------------------------------
// Search: by what it was, the bank's name for it, or the amount

const matches = (query: string, texts: ReadonlyArray<string>, paise: number): boolean => {
  const q = query.trim().toLowerCase()
  if (q === "") return true
  if (texts.some((t) => t.toLowerCase().includes(q))) return true
  const digits = q.replace(/[₹,\s]/g, "")
  return /^\d+(\.\d*)?$/.test(digits) && rupeesInput(paise).startsWith(digits)
}

// ---------------------------------------------------------------------------
// Recorded entries

// Income accounts as people say them.
const sourceNames: Record<string, string> = {
  Tickets: "Tickets",
  Contributions: "Contributions",
  Donations: "Donation",
  Sponsorship: "Sponsorship",
  CostRecovery: "Shared costs",
}
const kindNames: Record<string, string> = { payment: "Payment", reimbursement: "Paid back", transfer: "Transfer" }

interface EntryView {
  readonly direction: "in" | "out"
  readonly amount: number
  // For the totals: what it spent, and what came into the bank or cash
  // without spending (payments, donations). A charge moves neither.
  readonly spent: number
  readonly received: number
  readonly category: string
  readonly paidBy: string
  readonly split: string
}

const isMember = (account: string) => account.startsWith("Assets:Members:")
const isHeld = (account: string) => account.startsWith("Assets:Bank") || account.startsWith("Assets:Custody")

// What an entry is to a reader: money out when it spends or money leaves
// the bank, else money in; the spending in it, or else the sum of what moved
// one way; who paid; and who shares it.
const viewOf = (entry: Entry, members: ReadonlyArray<Member>, name: Names): EntryView => {
  const spending = entry.postings.filter((p) => p.account.startsWith("Expenses:"))
  const spent = spending.reduce((sum, p) => sum + p.amount, 0)
  const held = entry.postings.filter((p) => isHeld(p.account)).reduce((sum, p) => sum + p.amount, 0)
  const amount = spent > 0 ? spent : entry.postings.filter((p) => p.amount > 0).reduce((sum, p) => sum + p.amount, 0)
  const income = entry.postings.find((p) => p.account.startsWith("Income:"))?.account.split(":")[1]
  const expense = spending[0]?.account.split(":")[1]
  const category = expense ?? (income !== undefined ? (sourceNames[income] ?? income) : (kindNames[entry.kind] ?? entry.kind))
  const memberPostings = entry.postings.filter((p) => p.memberId !== null && isMember(p.account))
  const payers = memberPostings.filter((p) => p.amount < 0).map((p) => name(p.memberId))
  const sharers = memberPostings.filter((p) => p.amount > 0).map((p) => p.memberId)
  const paidBy = payers.length > 0 ? payers.join(", ") : entry.postings.some((p) => isHeld(p.account) && p.amount < 0) ? "Bank" : "—"
  const split =
    sharers.length === 0
      ? "—"
      : sharers.length === members.length
        ? "Everyone"
        : sharers.length === 1
          ? name(sharers[0]!)
          : `${sharers.length} people`
  return {
    direction: spent > 0 || held < 0 ? "out" : "in",
    amount,
    spent,
    received: spent === 0 && held > 0 ? held : 0,
    category,
    paidBy,
    split,
  }
}

const ReverseForm = (props: { readonly onReverse: (reason: string) => Promise<void>; readonly onCancel: () => void }) => {
  const [reason, setReason] = useState("")
  const { busy, error, run } = useAction()
  const submit = (event: FormEvent) => {
    event.preventDefault()
    void run(() => props.onReverse(reason.trim()))
  }
  return (
    <form className="stack inline-form" onSubmit={submit} aria-label="Reverse entry">
      <label>
        Why reverse it?
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Entered twice" required autoFocus />
      </label>
      <p className="muted small">Entries never change: this adds an entry that cancels it, with your reason.</p>
      <ErrorText error={error} />
      <div className="row">
        <button type="submit" className="danger" disabled={busy}>
          Reverse
        </button>
        <button type="button" onClick={props.onCancel}>
          Cancel
        </button>
      </div>
    </form>
  )
}

// A row's ⋯ menu. It closes on Esc, on a choice, or when focus leaves it.
const RowMenu = (props: { readonly label: string; readonly items: ReadonlyArray<{ label: string; onSelect: () => void }> }) => {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !open) return
    event.preventDefault()
    setOpen(false)
    button.current?.focus()
  }
  return (
    <div
      className="menu-wrap"
      onKeyDown={onKeyDown}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false)
      }}
    >
      <button
        ref={button}
        type="button"
        className="icon-button"
        aria-label={props.label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
          <circle cx="3.5" cy="8" r="1.3" />
          <circle cx="8" cy="8" r="1.3" />
          <circle cx="12.5" cy="8" r="1.3" />
        </svg>
      </button>
      {open && (
        <div className="menu" role="menu">
          {props.items.map((item, i) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              autoFocus={i === 0}
              onClick={() => {
                setOpen(false)
                item.onSelect()
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

const RecordedTable = (props: {
  readonly entries: ReadonlyArray<Entry>
  readonly members: ReadonlyArray<Member>
  readonly query: string
  readonly onClearSearch: () => void
  readonly onReverse: (entry: Entry, reason: string) => Promise<void>
}) => {
  const [reversing, setReversing] = useState<string | undefined>(undefined)
  const { entries, members } = props
  const name = namesOf(members)
  if (entries.length === 0) {
    return (
      <div className="empty">
        <p>No expenses yet. Add one, or import a file and accept its rows.</p>
      </div>
    )
  }
  const reversed = new Set(entries.flatMap((e) => (e.reversesId === null ? [] : [e.reversesId])))
  const byId = new Map(entries.map((e) => [e.id, e]))
  // A reversal reads as the entry it cancels, the other way round.
  const views = new Map(
    entries.map((entry) => {
      const original = entry.kind === "reversal" && entry.reversesId !== null ? byId.get(entry.reversesId) : undefined
      if (original === undefined) return [entry.id, viewOf(entry, members, name)] as const
      const view = viewOf(original, members, name)
      return [entry.id, { ...view, direction: view.direction === "out" ? "in" : "out", spent: 0, received: 0 }] as const
    }),
  )
  const visible = [...entries].reverse().filter((e) => matches(props.query, [e.payee, e.memo], views.get(e.id)!.amount))
  // Totals of what stands, neither reversed nor a reversal: money that
  // came in, and money spent (money out). Paying a member back is neither.
  const standing = entries.filter((e) => e.kind !== "reversal" && !reversed.has(e.id)).map((e) => views.get(e.id)!)
  const total = (direction: "in" | "out") =>
    standing.reduce((sum, v) => sum + (direction === "in" ? v.received : v.spent), 0)

  if (visible.length === 0) {
    return (
      <div className="empty">
        <p>No expenses match your search.</p>
        <button type="button" onClick={props.onClearSearch}>
          Clear search
        </button>
      </div>
    )
  }

  return (
    <div className="table-panel">
      <table className="grid entries">
        <thead>
          <tr>
            <th scope="col" className="col-seq">
              #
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
              <span className="sr-only">More</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {visible.map((entry) => {
            const view = views.get(entry.id)!
            const isReversed = reversed.has(entry.id)
            const note =
              entry.kind === "reversal"
                ? `reverses #${byId.get(entry.reversesId ?? "")?.seq ?? "?"}: ${entry.reason ?? ""}`
                : isReversed
                  ? "reversed"
                  : ""
            const classes = ["entry", isReversed ? "is-reversed" : "", entry.kind === "reversal" ? "is-reversal" : ""]
            return [
              <tr key={entry.id} className={classes.filter((c) => c !== "").join(" ")}>
                <td className="col-seq">#{entry.seq}</td>
                <td className="col-date">{shortDate(entry.date)}</td>
                <td className="col-what">
                  <div className="what">
                    <span className="phone-only muted">#{entry.seq} </span>
                    <span className="what-text">{entry.payee}</span>
                  </div>
                  {note !== "" && <div className="sub">{note}</div>}
                  {note === "" && entry.memo !== "" && <div className="sub wide-only">{entry.memo}</div>}
                  <div className="sub phone-only">
                    {[shortDate(entry.date), view.category, view.paidBy].filter((t) => t !== "—").join(" · ")}
                  </div>
                </td>
                <td className="col-cat">
                  <CategoryChip category={view.category} />
                </td>
                <td className="col-who">{view.paidBy}</td>
                <td className="col-split">{view.split}</td>
                <td className="col-amount">
                  <span className={view.direction === "out" ? "amount out" : "amount in"}>
                    {signedRupees(view.amount, view.direction)}
                  </span>
                </td>
                <td className="col-act">
                  {entry.kind !== "reversal" && !isReversed && (
                    <RowMenu
                      label={`More for #${entry.seq} ${entry.payee}`}
                      items={[{ label: "Reverse…", onSelect: () => setReversing(entry.id) }]}
                    />
                  )}
                </td>
              </tr>,
              reversing === entry.id && (
                <tr key={`${entry.id}-reverse`} className="reverse-row">
                  <td colSpan={8}>
                    <ReverseForm
                      onReverse={async (reason) => {
                        await props.onReverse(entry, reason)
                        setReversing(undefined)
                      }}
                      onCancel={() => setReversing(undefined)}
                    />
                  </td>
                </tr>
              ),
            ]
          })}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={8}>
              <span className="totals">
                <span>
                  Money in <span className="amount in">{signedRupees(total("in"), "in")}</span>
                </span>
                <span>
                  Money out <span className="amount out">{signedRupees(total("out"), "out")}</span>
                </span>
              </span>
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Not event money: drafts set aside, read-only

const DiscardedList = (props: { readonly drafts: ReadonlyArray<Draft>; readonly searching: boolean }) =>
  props.drafts.length === 0 ? (
    <div className="empty">
      <p>{props.searching ? "No rows here match your search." : "Nothing here. Rows you mark as not event money show here."}</p>
    </div>
  ) : (
    <>
      <p className="muted small">These rows are not recorded. They stay here so nothing disappears.</p>
      <div className="table-panel">
        <table className="grid discarded">
          <thead>
            <tr>
              <th scope="col" className="col-date">
                Date
              </th>
              <th scope="col" className="col-what">
                What
              </th>
              <th scope="col" className="col-amount">
                Amount
              </th>
            </tr>
          </thead>
          <tbody>
            {props.drafts.map((draft) => (
              <tr key={draft.id} className="set-aside">
                <td className="col-date">{shortDate(draft.fields.date)}</td>
                <td className="col-what">
                  <div className="what">
                    <span className="what-text">{draft.fields.description || "Untitled"}</span>
                  </div>
                  <div className="sub">{draft.counterparty}</div>
                </td>
                <td className="col-amount">
                  <span className="amount muted">{signedRupees(draft.fields.amount, draft.fields.direction)}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )

// ---------------------------------------------------------------------------
// The tab

export const ExpensesTab = (props: {
  readonly ledgerId: string
  readonly members: ReadonlyArray<Member>
  readonly entries: Loaded<ReadonlyArray<Entry>>
  // Failed with 403 for those who may not import: they see the entries only.
  readonly drafts: Loaded<ReadonlyArray<Draft>>
  readonly imports: ReadonlyArray<Import>
  readonly view: ExpensesView | undefined
  readonly onView: (view: ExpensesView) => void
  readonly onReverse: (entry: Entry, reason: string) => Promise<void>
  readonly onDraftsChanged: (posted: boolean) => void
}) => {
  const [query, setQuery] = useState("")
  const canImport = props.drafts.state === "ready"
  const drafts = canImport && props.drafts.state === "ready" ? props.drafts.value : []
  const find = (d: Draft) => matches(query, [d.fields.description, d.counterparty], d.fields.amount)
  const pending = drafts.filter((d) => d.status === "pending")
  const discarded = drafts.filter((d) => d.status === "rejected")
  // It opens on the drafts while any wait for review.
  const view: ExpensesView = !canImport ? "recorded" : (props.view ?? (pending.length > 0 ? "review" : "recorded"))
  const clear = () => setQuery("")
  const searching = query.trim() !== ""

  if (props.drafts.state === "loading") return <Skeleton rows={4} />

  const segment = (id: ExpensesView, label: string) => (
    <button type="button" className="seg" aria-pressed={view === id} onClick={() => props.onView(id)}>
      {label}
    </button>
  )

  return (
    <section className="expenses" aria-label="Expenses">
      <div className="toolbar">
        {canImport && (
          <div className="segmented" role="group" aria-label="Show">
            {segment("recorded", "Recorded")}
            {segment("review", `To review (${pending.length})`)}
            {segment("discarded", `Not event money (${discarded.length})`)}
          </div>
        )}
        <input
          type="search"
          className="search"
          aria-label="Search expenses"
          placeholder="Search by what, bank line or amount"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      {view === "review" && (
        <>
          <ImportStrips imports={props.imports} drafts={drafts} />
          <ReviewTable
            ledgerId={props.ledgerId}
            members={props.members}
            drafts={pending.filter(find)}
            searching={searching}
            onClearSearch={clear}
            onChanged={props.onDraftsChanged}
          />
          {pending.length > 0 && (
            <p className="muted small">
              To review: {formatRupees(pending.reduce((sum, d) => sum + d.fields.amount, 0))} in {pending.length} rows
            </p>
          )}
        </>
      )}

      {view === "discarded" && <DiscardedList drafts={discarded.filter(find)} searching={searching} />}

      {view === "recorded" &&
        (props.entries.state === "ready" ? (
          <RecordedTable
            entries={props.entries.value}
            members={props.members}
            query={query}
            onClearSearch={clear}
            onReverse={props.onReverse}
          />
        ) : props.entries.state === "failed" ? (
          <p className="muted">{props.entries.status === 403 ? "Only the organizers can see this for now." : props.entries.error}</p>
        ) : (
          <Skeleton rows={4} />
        ))}
    </section>
  )
}
