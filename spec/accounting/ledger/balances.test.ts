// Balances and who owes whom (docs/testing.md, "Balances").

import {
  accountBalances,
  type AccountPath,
  addBalances,
  type Amount,
  applyTransfers,
  buildEntry,
  custodyBalances,
  memberBalances,
  type Paise,
  suggestSettlements,
  totalOf,
} from "@egre/accounting"
import { describe, expect, it } from "@effect/vitest"
import type { CalendarDate, MemberId } from "@egre/domain"
import { Arbitrary, Result, Schema } from "effect"
import { groupLedger, ledger, memberBalanceList, runs } from "./generators.ts"

const options = { arbitrary: { runs: runs(200), size: 30 } }
const cut = Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 })))

describe("balances", () => {
  it.prop("the balance of each account equals the sum of its postings", [ledger()], ([{ entries }]) => {
    const balances = accountBalances(entries)
    const accounts = new Set(entries.flatMap((e) => e.postings.map((p) => p.account)))
    for (const account of accounts) {
      const sum = entries.flatMap((e) => e.postings).filter((p) => p.account === account).reduce(
        (s, p) => s + p.amount,
        0,
      )
      expect(balances.get(account) ?? 0).toBe(sum)
    }
    // And nothing else: only accounts with postings, and no zero balances.
    for (const [account, amount] of balances) {
      expect(accounts.has(account)).toBe(true)
      expect(amount).not.toBe(0)
    }
  }, options)

  it.prop("the order in which entries are applied does not change any balance", [ledger(), cut], ([{ entries }, k]) => {
    const n = entries.length === 0 ? 0 : k % entries.length
    const rotated = [...entries.slice(n), ...entries.slice(0, n)]
    expect(accountBalances(rotated)).toEqual(accountBalances(entries))
    expect(accountBalances([...entries].reverse())).toEqual(accountBalances(entries))
  }, options)

  it.prop("the sum of all balances in a ledger is zero", [ledger()], ([{ entries }]) => {
    expect(totalOf(accountBalances(entries))).toBe(0)
  }, options)

  it.prop("balances are additive over concatenation", [ledger(), ledger()], ([a, b]) => {
    expect(accountBalances([...a.entries, ...b.entries])).toEqual(
      addBalances(accountBalances(a.entries), accountBalances(b.entries)),
    )
  }, options)

  it.prop(
    "member and custody balances are the member and custody accounts, by member",
    [ledger()],
    ([{ entries, members }]) => {
      const accounts = accountBalances(entries)
      const byMember = memberBalances(entries)
      const custody = custodyBalances(entries)
      for (const m of members) {
        expect(byMember.get(m.id) ?? 0).toBe(accounts.get(`Assets:Members:${m.handle}` as AccountPath) ?? 0)
        expect(custody.get(m.id) ?? 0).toBe(accounts.get(`Assets:Custody:${m.handle}` as AccountPath) ?? 0)
      }
      const ids = new Set<string>(members.map((m) => m.id))
      for (const id of [...byMember.keys(), ...custody.keys()]) expect(ids.has(id)).toBe(true)
    },
    options,
  )
})

const keyed = (amounts: ReadonlyArray<Paise>): ReadonlyMap<string, Paise> =>
  new Map(amounts.map((a, i) => [`m${i}`, a]))

/** The same amounts with one more key that brings the sum to zero. */
const zeroSum = (amounts: ReadonlyArray<Paise>): ReadonlyMap<string, Paise> => {
  const m = new Map(keyed(amounts))
  m.set("last", -amounts.reduce((s, a) => s + a, 0) as Paise)
  return m
}

describe("who owes whom", () => {
  it.prop("when balances sum to zero, the transfers clear every balance", [memberBalanceList], ([amounts]) => {
    const balances = zeroSum(amounts)
    const { residual, transfers } = suggestSettlements(balances)
    expect(residual.size).toBe(0)
    expect(applyTransfers(balances, transfers).size).toBe(0)
  }, options)

  it.prop("otherwise, the transfers leave exactly the residual, all on one side", [memberBalanceList], ([amounts]) => {
    const balances = keyed(amounts)
    const { residual, transfers } = suggestSettlements(balances)
    expect(applyTransfers(balances, transfers)).toEqual(residual)
    expect(totalOf(residual)).toBe(totalOf(balances))
    const signs = new Set([...residual.values()].map(Math.sign))
    expect(signs.size).toBeLessThanOrEqual(1)
  }, options)

  it.prop(
    "there are fewer transfers than people with a balance, each positive, from a debtor to a creditor",
    [memberBalanceList],
    ([amounts]) => {
      const balances = zeroSum(amounts)
      const open = [...balances.values()].filter((a) => a !== 0).length
      const { transfers } = suggestSettlements(balances)
      expect(transfers.length).toBeLessThanOrEqual(Math.max(0, open - 1))
      for (const t of transfers) {
        expect(t.amount).toBeGreaterThan(0)
        expect(balances.get(t.from)!).toBeGreaterThan(0)
        expect(balances.get(t.to)!).toBeLessThan(0)
      }
    },
    options,
  )

  it.prop("nobody pays more than they owe, or receives more than they are owed", [memberBalanceList], ([amounts]) => {
    const balances = keyed(amounts)
    const { transfers } = suggestSettlements(balances)
    const paid = new Map<string, number>()
    const received = new Map<string, number>()
    for (const t of transfers) {
      paid.set(t.from, (paid.get(t.from) ?? 0) + t.amount)
      received.set(t.to, (received.get(t.to) ?? 0) + t.amount)
    }
    for (const [k, v] of paid) expect(v).toBeLessThanOrEqual(balances.get(k)!)
    for (const [k, v] of received) expect(v).toBeLessThanOrEqual(-balances.get(k)!)
  }, options)

  it.prop("the suggestion is the same on every run", [memberBalanceList], ([amounts]) => {
    expect(suggestSettlements(keyed(amounts))).toEqual(suggestSettlements(keyed(amounts)))
  }, options)

  it.prop("in a group, settling the suggested transfers clears every member", [groupLedger], ([{ entries }]) => {
    const balances: ReadonlyMap<MemberId, Paise> = memberBalances(entries)
    expect(totalOf(balances)).toBe(0)
    const { residual, transfers } = suggestSettlements(balances)
    expect(residual.size).toBe(0)
    expect(applyTransfers(balances, transfers).size).toBe(0)
  }, options)

  it.prop(
    "in a group, posting the suggested transfers as settlement entries clears every member",
    [groupLedger],
    ([{ entries, members }]) => {
      const byId = new Map(members.map((m) => [m.id, m]))
      const { transfers } = suggestSettlements(memberBalances(entries))
      const settlements = transfers.map((t) =>
        Result.getOrThrow(buildEntry({
          _tag: "settlement",
          date: "2026-01-31" as CalendarDate,
          payee: "Settle up",
          memo: "",
          source: "manual",
          sourceRef: null,
          from: byId.get(t.from)!,
          to: byId.get(t.to)!,
          amount: t.amount as Amount,
        }))
      )
      expect(memberBalances([...entries, ...settlements]).size).toBe(0)
    },
    options,
  )
})
