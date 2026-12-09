import type { CalendarDate, Slug } from "@egre/domain"
import type { Entry } from "../records.ts"
import type { Paise } from "../values.ts"
import { compareAccounts } from "./accounts.ts"
import type { AmountAt } from "./balances.ts"

// The Ledger export (D8, docs/accounting.md "Ledger export"): journals that
// GNU Ledger and hledger both read, and that pass `hledger check --strict`
// and `ledger --strict --pedantic`.

/** What the export needs from an entry. A domain Entry fits. */
export type ExportEntry = Pick<Entry, "id" | "seq" | "date" | "kind" | "payee" | "memo" | "postings" | "reversesId">

/**
 * One transaction in a journal. Most are entries. A participant's view also
 * has `aggregate` transactions, which are not entries.
 */
export interface JournalTransaction {
  readonly date: CalendarDate
  readonly payee: string
  readonly memo: string
  /** Metadata, written as `; name: value` lines, in this order. */
  readonly tags: ReadonlyArray<readonly [name: string, value: string]>
  readonly postings: ReadonlyArray<AmountAt>
}

/** The tags an export may write. Each is declared, for `ledger --pedantic`. */
const EXPORT_TAGS = ["egre-entry", "egre-kind", "egre-links", "egre-covers"] as const

/**
 * Entries as journal transactions, in the given order. A reversal and the
 * entry it reverses each get an `egre-links` tag with the other's number,
 * when both are in `entries`. Several numbers are separated by spaces,
 * because hledger ends a tag value at a comma.
 */
export const toTransactions = (entries: ReadonlyArray<ExportEntry>): ReadonlyArray<JournalTransaction> => {
  const seqOf = new Map(entries.map((e) => [e.id, e.seq]))
  const links = new Map<number, Array<number>>()
  const link = (from: number, to: number) => {
    const list = links.get(from) ?? []
    list.push(to)
    links.set(from, list)
  }
  for (const e of entries) {
    const original = e.reversesId === null ? undefined : seqOf.get(e.reversesId)
    if (original === undefined) continue
    link(e.seq, original)
    link(original, e.seq)
  }
  return entries.map((e) => {
    const linked = links.get(e.seq)
    return {
      date: e.date,
      payee: e.payee,
      memo: e.memo,
      tags: [
        ["egre-entry", String(e.seq)],
        ["egre-kind", e.kind],
        ...(linked === undefined
          ? []
          : [["egre-links", [...linked].sort((a, b) => a - b).join(" ")] as const]),
      ],
      postings: e.postings.map((p) => ({ account: p.account, amount: p.amount })),
    }
  })
}

const groupThousands = (digits: string): string => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",")

/** An amount as the journal writes it: `INR 1,234.56`, `INR -0.05`. */
export const formatAmount = (amount: Paise): string => {
  if (!Number.isSafeInteger(amount)) throw new RangeError(`Amount ${amount} is not a safe integer`)
  const abs = Math.abs(amount)
  const rupees = Math.floor(abs / 100)
  const paise = abs % 100
  return `INR ${amount < 0 ? "-" : ""}${groupThousands(String(rupees))}.${String(paise).padStart(2, "0")}`
}

/**
 * Text that is safe on one journal line. A lone UTF-16 surrogate, which has
 * no UTF-8 form, becomes U+FFFD. Control characters and line breaks become
 * spaces, `;` (which starts a comment in hledger) becomes `,`, and runs of
 * whitespace (two spaces end a field in Ledger) become one space.
 */
export const journalText = (text: string): string =>
  text
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD")
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ")
    .replace(/;/g, ",")
    .replace(/\s+/g, " ")
    .trim()

/**
 * A payee that cannot be misread. On top of `journalText`: `|` would split
 * the payee from the note in hledger, so it becomes `/`; a leading `(` would
 * start a transaction code, and a leading `*` or `!` a status, so they are
 * replaced. An empty payee becomes `-`.
 */
export const journalPayee = (payee: string): string => {
  const text = journalText(payee).replace(/\|/g, "/").replace(/^[(*!]+/, (m) => "-".repeat(m.length)).trim()
  return text === "" ? "-" : text
}

export interface RenderOptions {
  /** Comment lines at the top, such as the ledger's name and the view. */
  readonly header?: ReadonlyArray<string>
  /**
   * A prefix on every account, for an org-wide file that holds several
   * ledgers: `<ledger-slug>:Assets:...`.
   */
  readonly accountPrefix?: Slug
}

/**
 * Writes a journal: header comments, then `commodity`, `account` and `tag`
 * directives (so that the strict checks of both tools pass), then the
 * transactions in the given order, each as `date * payee | memo`.
 */
export const renderJournal = (
  transactions: ReadonlyArray<JournalTransaction>,
  options: RenderOptions = {},
): string => {
  const prefix = options.accountPrefix === undefined ? "" : `${options.accountPrefix}:`
  const accounts = [...new Set(transactions.flatMap((t) => t.postings.map((p) => p.account)))].sort(compareAccounts)
  const lines: Array<string> = []
  for (const h of options.header ?? []) lines.push(`; ${journalText(h)}`.trimEnd())
  if (lines.length > 0) lines.push("")
  lines.push("commodity INR", "    format INR 1,000.00", "")
  for (const a of accounts) lines.push(`account ${prefix}${a}`)
  if (accounts.length > 0) lines.push("")
  for (const t of EXPORT_TAGS) lines.push(`tag ${t}`)

  for (const t of transactions) {
    lines.push("")
    const memo = journalText(t.memo)
    lines.push(`${t.date} * ${journalPayee(t.payee)}${memo === "" ? "" : ` | ${memo}`}`)
    for (const [name, value] of t.tags) lines.push(`    ; ${name}: ${journalText(value)}`)
    const width = Math.max(...t.postings.map((p) => prefix.length + p.account.length))
    const amounts = t.postings.map((p) => formatAmount(p.amount))
    const amountWidth = Math.max(...amounts.map((a) => a.length))
    t.postings.forEach((p, i) => {
      lines.push(`    ${(prefix + p.account).padEnd(width)}  ${amounts[i]!.padStart(amountWidth)}`)
    })
  }
  return lines.join("\n") + "\n"
}

/** The full books of a ledger as a journal. */
export const exportJournal = (entries: ReadonlyArray<ExportEntry>, options: RenderOptions = {}): string =>
  renderJournal(toTransactions(entries), options)
