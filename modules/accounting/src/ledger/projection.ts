import type { CalendarDate, Handle } from "@egre/domain"
import type { EntryKind } from "../records.ts"
import type { Paise } from "../values.ts"
import { compareAccounts, handleOf, isMemberAccount, memberAccount, othersAccount } from "./accounts.ts"
import type { AmountAt } from "./balances.ts"
import { type ExportEntry, type JournalTransaction, renderJournal, type RenderOptions, toTransactions } from "./journal.ts"

// A participant's view of the books (D6, docs/accounting.md "Ledger export"):
// 1. their own postings as they are;
// 2. in each entry they can see, other people's member accounts summed into
//    Assets:Members:others;
// 3. entries they cannot see summed into one `aggregate` transaction per
//    month.
// Every account other than member accounts keeps its true balance.

/**
 * Kinds a participant sees by default, even when they are not in the entry:
 * expense lines (D16), charges, donations and handovers. Payments,
 * contributions, reimbursements and settlements of other people are private
 * (D6). A
 * reversal is shown when it names no other member.
 */
const PUBLIC_KINDS: ReadonlySet<EntryKind> = new Set(["spend", "split", "spend+split", "charge", "donation", "handover"])

/**
 * The default visibility for a participant: an entry that touches their own
 * member account, or one of a public kind. The permission model may widen or
 * narrow this per ledger (D15 to D18); pass another predicate to
 * `participantView` for that.
 */
export const participantCanSee = (viewer: Handle) => (entry: ExportEntry): boolean => {
  const own = memberAccount(viewer)
  if (entry.postings.some((p) => p.account === own)) return true
  if (entry.kind === "reversal") return !entry.postings.some((p) => isMemberAccount(p.account))
  return PUBLIC_KINDS.has(entry.kind)
}

const isOther = (viewer: Handle, account: string): boolean =>
  isMemberAccount(account) && handleOf(account) !== viewer

/**
 * Postings with other people's member accounts summed into one
 * `Assets:Members:others` posting. The viewer's member postings and the
 * others posting take the place of the first member posting. Other postings
 * keep their place. A zero sum is left out.
 */
const collapse = (viewer: Handle, postings: ReadonlyArray<AmountAt>): ReadonlyArray<AmountAt> => {
  const out: Array<AmountAt> = []
  let placed = false
  let others = 0
  for (const p of postings) if (isOther(viewer, p.account)) others += p.amount
  for (const p of postings) {
    if (!isMemberAccount(p.account)) {
      out.push(p)
    } else if (!placed) {
      placed = true
      for (const q of postings) if (isMemberAccount(q.account) && !isOther(viewer, q.account)) out.push(q)
      if (others !== 0) out.push({ account: othersAccount, amount: others as Paise })
    }
  }
  return out
}

/** Sums postings by account, collapsing other members, in chart order, leaving out zeros. */
const aggregate = (viewer: Handle, postings: ReadonlyArray<AmountAt>): ReadonlyArray<AmountAt> => {
  const totals = new Map<string, number>()
  for (const p of postings) {
    const account = isOther(viewer, p.account) ? othersAccount : p.account
    totals.set(account, (totals.get(account) ?? 0) + p.amount)
  }
  return [...totals]
    .filter(([, amount]) => amount !== 0)
    .sort(([a], [b]) => compareAccounts(a, b))
    .map(([account, amount]) => ({ account: account as AmountAt["account"], amount: amount as Paise }))
}

export interface ParticipantViewOptions {
  /** Which entries the viewer sees in detail. Defaults to `participantCanSee(viewer)`. */
  readonly canSee?: (entry: ExportEntry) => boolean
}

/**
 * The journal transactions a participant may see. Visible entries come in
 * their given order, and each month's aggregate follows the last visible
 * entry of that month or earlier, dated on the last day it covers. Links
 * between entries are kept only when both are visible.
 */
export const participantView = (
  entries: ReadonlyArray<ExportEntry>,
  viewer: Handle,
  options: ParticipantViewOptions = {},
): ReadonlyArray<JournalTransaction> => {
  const canSee = options.canSee ?? participantCanSee(viewer)
  const visible = entries.filter(canSee)
  const hidden = entries.filter((e) => !canSee(e))

  // An entry made only of other people's member postings collapses to
  // nothing, and is left out.
  const shown: Array<JournalTransaction> = toTransactions(visible)
    .map((t) => ({ ...t, postings: collapse(viewer, t.postings) }))
    .filter((t) => t.postings.length > 0)

  const months = new Map<string, Array<ExportEntry>>()
  for (const e of hidden) {
    const month = e.date.slice(0, 7)
    const list = months.get(month) ?? []
    list.push(e)
    months.set(month, list)
  }
  const aggregates: Array<JournalTransaction> = []
  for (const month of [...months.keys()].sort()) {
    const covered = months.get(month)!
    const postings = aggregate(viewer, covered.flatMap((e) => e.postings))
    if (postings.length === 0) continue
    const date = covered.map((e) => e.date).sort().at(-1)! as CalendarDate
    aggregates.push({
      date,
      payee: "Egre",
      memo: "Other people's activity, summed",
      tags: [
        ["egre-kind", "aggregate"],
        ["egre-covers", covered.map((e) => e.seq).sort((a, b) => a - b).join(" ")],
      ],
      postings,
    })
  }

  // Merge by date, keeping the order of visible entries and putting each
  // aggregate after the visible entries of its date.
  const out: Array<JournalTransaction> = []
  let next = 0
  for (const t of shown) {
    while (next < aggregates.length && aggregates[next]!.date < t.date) out.push(aggregates[next++]!)
    out.push(t)
  }
  while (next < aggregates.length) out.push(aggregates[next++]!)
  return out
}

/** A participant's export: their view, as a journal. */
export const exportParticipantJournal = (
  entries: ReadonlyArray<ExportEntry>,
  viewer: Handle,
  options: ParticipantViewOptions & RenderOptions = {},
): string => renderJournal(participantView(entries, viewer, options), options)
