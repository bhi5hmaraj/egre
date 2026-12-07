import { type AccountPath, AccountBalance, type MemberId, type Paise } from "@egre/domain"
import { compareAccounts, isCustodyAccount, isMemberAccount } from "./accounts.ts"

// Balances are sums of postings (docs/accounting.md). Every function here
// leaves out accounts whose balance is zero, so two sets of balances are
// equal exactly when their maps are equal.

/** A posting as the balance functions need it. Domain postings fit. */
export interface AmountAt {
  readonly account: AccountPath
  readonly amount: Paise
}

/** Anything with postings: a NewEntry, an Entry, or a journal transaction. */
export interface HasPostings<P extends AmountAt = AmountAt> {
  readonly postings: ReadonlyArray<P>
}

/** Non-zero balances by account, sorted in chart order. */
export type Balances = ReadonlyMap<AccountPath, Paise>

const safe = (n: number): Paise => {
  if (!Number.isSafeInteger(n)) throw new RangeError(`A balance of ${n} is beyond a safe integer`)
  return n as Paise
}

const sortedNonZero = <K>(totals: Map<K, number>, compare: (a: K, b: K) => number): ReadonlyMap<K, Paise> => {
  const keys = [...totals.keys()].filter((k) => totals.get(k) !== 0).sort(compare)
  return new Map(keys.map((k) => [k, safe(totals.get(k)!)]))
}

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** The balance of every account with a non-zero balance. */
export const accountBalances = (entries: Iterable<HasPostings>): Balances => {
  const totals = new Map<AccountPath, number>()
  for (const entry of entries) {
    for (const p of entry.postings) totals.set(p.account, safe((totals.get(p.account) ?? 0) + p.amount))
  }
  return sortedNonZero(totals, compareAccounts)
}

/** The balance of one account: 0 if it has none. */
export const balanceOf = (balances: Balances, account: AccountPath): Paise => balances.get(account) ?? (0 as Paise)

/** The sum of two sets of balances. */
export const addBalances = (a: Balances, b: Balances): Balances => {
  const totals = new Map<AccountPath, number>(a)
  for (const [account, amount] of b) totals.set(account, safe((totals.get(account) ?? 0) + amount))
  return sortedNonZero(totals, compareAccounts)
}

/** The total of a set of balances. For a whole ledger it is always zero. */
export const totalOf = (balances: ReadonlyMap<unknown, Paise>): Paise => {
  let total = 0
  for (const amount of balances.values()) total = safe(total + amount)
  return total as Paise
}

/** Balances as domain records, in chart order. */
export const toAccountBalances = (balances: Balances): ReadonlyArray<AccountBalance> =>
  [...balances].map(([account, amount]) => new AccountBalance({ account, amount }))

/** A posting that may belong to a member. Domain postings fit. */
export interface MemberAmountAt extends AmountAt {
  readonly memberId: MemberId | null
}

const byMember = (
  entries: Iterable<HasPostings<MemberAmountAt>>,
  include: (account: string) => boolean,
): ReadonlyMap<MemberId, Paise> => {
  const totals = new Map<MemberId, number>()
  for (const entry of entries) {
    for (const p of entry.postings) {
      if (p.memberId === null || !include(p.account)) continue
      totals.set(p.memberId, safe((totals.get(p.memberId) ?? 0) + p.amount))
    }
  }
  return sortedNonZero(totals, compareStrings)
}

/**
 * Each member's balance with the ledger: the sum of their
 * `Assets:Members:<handle>` postings. Positive: they owe the ledger.
 * Negative: the ledger owes them. Money they hold for the ledger is not
 * included; see `custodyBalances`.
 */
export const memberBalances = (entries: Iterable<HasPostings<MemberAmountAt>>): ReadonlyMap<MemberId, Paise> =>
  byMember(entries, isMemberAccount)

/** Ledger money each member holds: the sum of their `Assets:Custody:<handle>` postings. */
export const custodyBalances = (entries: Iterable<HasPostings<MemberAmountAt>>): ReadonlyMap<MemberId, Paise> =>
  byMember(entries, isCustodyAccount)

// ---------------------------------------------------------------------------
// Who owes whom
// ---------------------------------------------------------------------------

/** One suggested payment: `from` pays `to` directly. */
export interface Transfer<K> {
  readonly from: K
  readonly to: K
  readonly amount: Paise
}

/**
 * Suggested payments.
 *
 * `transfers` move money from those who owe (positive balance) to those who
 * are owed (negative balance). `residual` is what is left once one side runs
 * out. It is empty when the balances sum to zero, as member balances do in a
 * group. In an event the rest is settled with the fund, by payments and
 * reimbursements.
 */
export interface Settlement<K> {
  readonly transfers: ReadonlyArray<Transfer<K>>
  readonly residual: ReadonlyMap<K, Paise>
}

/**
 * Suggests who pays whom, greedily: the largest debtor pays the largest
 * creditor, and so on. Each transfer clears at least one person, so there
 * are fewer transfers than people with a non-zero balance. Ties go by the
 * order of `balances`, so the result is deterministic.
 */
export const suggestSettlements = <K>(balances: ReadonlyMap<K, Paise>): Settlement<K> => {
  const open = [...balances].filter(([, amount]) => amount !== 0).map(([key, amount], order) => ({
    key,
    amount: amount as number,
    order,
  }))
  const largest = (sign: 1 | -1) => {
    let best: (typeof open)[number] | undefined
    for (const item of open) {
      if (Math.sign(item.amount) !== sign) continue
      if (best === undefined || Math.abs(item.amount) > Math.abs(best.amount)) best = item
    }
    return best
  }
  const transfers: Array<Transfer<K>> = []
  for (;;) {
    const debtor = largest(1)
    const creditor = largest(-1)
    if (debtor === undefined || creditor === undefined) break
    const amount = Math.min(debtor.amount, -creditor.amount)
    transfers.push({ from: debtor.key, to: creditor.key, amount: amount as Paise })
    debtor.amount -= amount
    creditor.amount += amount
  }
  const residual = new Map<K, Paise>()
  for (const item of open) if (item.amount !== 0) residual.set(item.key, item.amount as Paise)
  return { transfers, residual }
}

/**
 * The balances after the transfers are paid: the payer's balance goes down
 * and the payee's goes up. Zero balances are left out.
 */
export const applyTransfers = <K>(
  balances: ReadonlyMap<K, Paise>,
  transfers: ReadonlyArray<Transfer<K>>,
): ReadonlyMap<K, Paise> => {
  const totals = new Map<K, number>(balances)
  for (const t of transfers) {
    totals.set(t.from, safe((totals.get(t.from) ?? 0) - t.amount))
    totals.set(t.to, safe((totals.get(t.to) ?? 0) + t.amount))
  }
  const result = new Map<K, Paise>()
  for (const [key, amount] of totals) if (amount !== 0) result.set(key, amount as Paise)
  return result
}
