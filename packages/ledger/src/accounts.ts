import { AccountPath, type Category, type Slug } from "@egre/domain"
import { Schema } from "effect"

// Account paths from the chart of accounts in docs/accounting.md. The ledger
// core builds every path through these helpers, so a builder cannot misspell
// one.

const isAccountPath = Schema.is(AccountPath)

// The paths built here are valid by construction: every segment comes from a
// Slug or a Category, whose patterns fit an AccountPath segment. The check is
// still made, so that a change to a pattern fails loudly instead of writing a
// bad account.
const path = (value: string): AccountPath => {
  if (!isAccountPath(value)) throw new Error(`Not a valid account path: ${JSON.stringify(value)}`)
  return value
}

export const MEMBERS_PREFIX = "Assets:Members:"
export const CUSTODY_PREFIX = "Assets:Custody:"
export const BANK_PREFIX = "Assets:Bank:"

// A participant's view sums other people's member accounts into this one
// (docs/accounting.md, "Ledger export"). No member may have the handle
// "others", and validateEntry refuses it.
export const OTHERS_HANDLE = "others"

/** `Assets:Members:<handle>`: a person's balance with the ledger. Positive: they owe the ledger. */
export const memberAccount = (handle: Slug): AccountPath => path(MEMBERS_PREFIX + handle)

/** `Assets:Custody:<handle>`: ledger money a person holds. */
export const custodyAccount = (handle: Slug): AccountPath => path(CUSTODY_PREFIX + handle)

/** `Assets:Bank:<name>`: money in an account of the ledger or org. */
export const bankAccount = (name: Slug): AccountPath => path(BANK_PREFIX + name)

/** `Expenses:<category>[:<sub>]`. */
export const expenseAccount = (category: Category, sub?: Category): AccountPath =>
  path(sub === undefined ? `Expenses:${category}` : `Expenses:${category}:${sub}`)

/** `Assets:Members:others`, used only in a participant's view. */
export const othersAccount: AccountPath = path(MEMBERS_PREFIX + OTHERS_HANDLE)

export const incomeTickets: AccountPath = path("Income:Tickets")
export const incomeContributions: AccountPath = path("Income:Contributions")
export const incomeDonations: AccountPath = path("Income:Donations")
export const incomeSponsorship: AccountPath = path("Income:Sponsorship")
export const incomeCostRecovery: AccountPath = path("Income:CostRecovery")
export const equitySurplus: AccountPath = path("Equity:Surplus")

/** Whether a string is a valid account path. */
export const isValidAccountPath = (value: string): value is AccountPath => isAccountPath(value)

/** True for `Assets:Members:<handle>`. */
export const isMemberAccount = (account: string): boolean => account.startsWith(MEMBERS_PREFIX)

/** True for `Assets:Custody:<handle>`. */
export const isCustodyAccount = (account: string): boolean => account.startsWith(CUSTODY_PREFIX)

/**
 * The handle in `Assets:Members:<handle>` or `Assets:Custody:<handle>`, or
 * undefined for any other account. A path with more segments after the
 * handle also gives undefined.
 */
export const handleOf = (account: string): string | undefined => {
  const prefix = isMemberAccount(account) ? MEMBERS_PREFIX : isCustodyAccount(account) ? CUSTODY_PREFIX : undefined
  if (prefix === undefined) return undefined
  const rest = account.slice(prefix.length)
  return rest.includes(":") ? undefined : rest
}

// The order of account types in the chart of accounts. Used to sort account
// lists the same way everywhere.
const TYPE_ORDER = ["Assets", "Liabilities", "Income", "Expenses", "Equity"] as const

/** Compares accounts: by type in chart order, then by path. */
export const compareAccounts = (a: string, b: string): number => {
  const ta = TYPE_ORDER.indexOf(a.split(":")[0] as (typeof TYPE_ORDER)[number])
  const tb = TYPE_ORDER.indexOf(b.split(":")[0] as (typeof TYPE_ORDER)[number])
  if (ta !== tb) return ta - tb
  return a < b ? -1 : a > b ? 1 : 0
}
