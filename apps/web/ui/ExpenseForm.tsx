// Record an expense: who paid, how much, and how it is split among the
// members, equally or by exact amounts. It becomes one `spend+split` entry
// (docs/accounting.md): the payer fronted the money, and each member owes
// their share. Exact amounts are weights that sum to the total, so the
// ledger core's split gives each member exactly their amount (D61).
import { type FormEvent, useState } from "react"
import { api, type ExpenseForm as Form, type Member, type MemberRef, type SessionUser } from "./api.ts"
import { formatRupees, parseRupees } from "./money.ts"
import { ErrorText, today, useAction } from "./shared.tsx"

const categories = ["Food", "Accommodation", "Travel", "Activities", "Supplies", "Other"] as const

const refOf = (member: Member): MemberRef => ({ id: member.id, handle: member.handle })

export const ExpenseForm = (props: {
  readonly ledgerId: string
  readonly members: ReadonlyArray<Member>
  readonly user: SessionUser
  readonly onRecorded: () => void
  readonly onCancel: () => void
}) => {
  const me = props.members.find((m) => m.userId === props.user.id) ?? props.members[0]
  const [payee, setPayee] = useState("")
  const [amountText, setAmountText] = useState("")
  const [paidBy, setPaidBy] = useState(me?.id ?? "")
  const [category, setCategory] = useState<string>("Food")
  const [date, setDate] = useState(today())
  const [mode, setMode] = useState<"equal" | "exact">("equal")
  const [included, setIncluded] = useState<ReadonlySet<string>>(() => new Set(props.members.map((m) => m.id)))
  const [exact, setExact] = useState<Record<string, string>>({})
  const { busy, error, run, setError } = useAction()

  const amount = parseRupees(amountText)
  const exactPaise = props.members.map((m) => ({ member: m, paise: parseRupees(exact[m.id] ?? "") ?? 0 }))
  const exactSum = exactPaise.reduce((sum, x) => sum + x.paise, 0)
  const badExact = props.members.filter((m) => (exact[m.id] ?? "").trim() !== "" && parseRupees(exact[m.id]!) === undefined)

  // The split as the form says it, or the reason it cannot be sent.
  const split = (): ReadonlyArray<{ member: MemberRef; weight: number }> | string => {
    if (amount === undefined || amount <= 0) return "Enter the amount in rupees, such as 3000 or 450.50."
    if (mode === "equal") {
      const among = props.members.filter((m) => included.has(m.id))
      if (among.length === 0) return "Choose at least one person to split with."
      return among.map((m) => ({ member: refOf(m), weight: 1 }))
    }
    if (badExact.length > 0) return `The amount for ${badExact[0]!.displayName} is not a number of rupees.`
    if (exactSum !== amount) {
      return `The shares add up to ${formatRupees(exactSum)}, not ${formatRupees(amount)}.`
    }
    return exactPaise.filter((x) => x.paise > 0).map((x) => ({ member: refOf(x.member), weight: x.paise }))
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const among = split()
    if (typeof among === "string") {
      setError(among)
      return
    }
    const payer = props.members.find((m) => m.id === paidBy)
    if (payer === undefined || amount === undefined) {
      setError("Choose who paid.")
      return
    }
    const form: Form = {
      _tag: "spend+split",
      date,
      payee: payee.trim(),
      memo: "",
      source: "manual",
      sourceRef: null,
      amount,
      category,
      subcategory: null,
      paidBy: { _tag: "Fronted", member: refOf(payer) },
      among,
    }
    void run(async () => {
      await api.record(props.ledgerId, form)
      props.onRecorded()
    })
  }

  const equalShare =
    amount !== undefined && included.size > 0 ? formatRupees(Math.floor(amount / included.size)) : undefined

  return (
    <form className="card stack" onSubmit={submit} aria-label="Add an expense">
      <h2>Add an expense</h2>
      <label>
        What was it?
        <input value={payee} onChange={(e) => setPayee(e.target.value)} placeholder="Dinner at Rasoi" required autoFocus />
      </label>
      <div className="row wrap">
        <label className="grow">
          Amount (₹)
          <input
            value={amountText}
            onChange={(e) => setAmountText(e.target.value)}
            inputMode="decimal"
            placeholder="3000"
            required
          />
        </label>
        <label className="grow">
          Paid by
          <select value={paidBy} onChange={(e) => setPaidBy(e.target.value)}>
            {props.members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.displayName}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="row wrap">
        <label className="grow">
          Category
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            {categories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
        <label className="grow">
          Date
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
        </label>
      </div>
      <fieldset className="choice">
        <legend>Split</legend>
        <div className="row">
          <label>
            <input type="radio" name="split" checked={mode === "equal"} onChange={() => setMode("equal")} />
            Equally
          </label>
          <label>
            <input type="radio" name="split" checked={mode === "exact"} onChange={() => setMode("exact")} />
            Exact amounts
          </label>
        </div>
        {mode === "equal" ? (
          <ul className="list split">
            {props.members.map((m) => (
              <li key={m.id}>
                <label>
                  <input
                    type="checkbox"
                    checked={included.has(m.id)}
                    onChange={(e) => {
                      const next = new Set(included)
                      if (e.target.checked) next.add(m.id)
                      else next.delete(m.id)
                      setIncluded(next)
                    }}
                  />
                  {m.displayName}
                  {included.has(m.id) && equalShare !== undefined && <span className="muted small"> about {equalShare}</span>}
                </label>
              </li>
            ))}
          </ul>
        ) : (
          <>
            <ul className="list split">
              {props.members.map((m) => (
                <li key={m.id}>
                  <label className="exact">
                    <span>{m.displayName}</span>
                    <input
                      value={exact[m.id] ?? ""}
                      onChange={(e) => setExact({ ...exact, [m.id]: e.target.value })}
                      inputMode="decimal"
                      placeholder="0"
                      aria-label={`Share of ${m.displayName}`}
                    />
                  </label>
                </li>
              ))}
            </ul>
            {amount !== undefined && (
              <p className={exactSum === amount ? "muted small" : "small warn-text"}>
                {exactSum === amount
                  ? "The shares add up."
                  : exactSum < amount
                    ? `${formatRupees(amount - exactSum)} left to share.`
                    : `${formatRupees(exactSum - amount)} too much.`}
              </p>
            )}
          </>
        )}
      </fieldset>
      <ErrorText error={error} />
      <div className="row">
        <button type="submit" className="primary" disabled={busy}>
          Save expense
        </button>
        <button type="button" onClick={props.onCancel}>
          Cancel
        </button>
      </div>
    </form>
  )
}
