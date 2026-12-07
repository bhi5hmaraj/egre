// The Ledger export, checked against two independent implementations:
// hledger and GNU Ledger (D8, D61, docs/testing.md "The Ledger export").

import { spawnSync } from "node:child_process"
import { describe, expect, it } from "@effect/vitest"
import type { Paise, Slug } from "@egre/domain"
import {
  accountBalances,
  exportJournal,
  exportParticipantJournal,
  formatAmount,
  isMemberAccount,
  journalPayee,
  journalText,
} from "@egre/ledger"
import { Arbitrary, Schema } from "effect"
import { ledger, runs } from "./generators.ts"

// About 50 journals on every run, 500 at night.
const options = { arbitrary: { runs: runs(50), size: 30 }, timeout: 120_000 }

const run = (tool: string, args: ReadonlyArray<string>, journal: string): string => {
  // hledger reads its input in the locale's encoding, so it needs a UTF-8 locale.
  const result = spawnSync(tool, args, {
    input: journal,
    encoding: "utf8",
    env: { ...process.env, LANG: "C.UTF-8", LC_ALL: "C.UTF-8" },
  })
  if (result.error !== undefined) throw result.error
  if (result.status !== 0 || result.stderr.trim() !== "") {
    throw new Error(`${tool} ${args.join(" ")} failed (${result.status}):\n${result.stderr}\n--- journal ---\n${journal}`)
  }
  return result.stdout
}

/** "INR -1,234.05", "INR 1234.05" or "0" as paise, without floating point. */
const parseAmount = (text: string): number => {
  const match = /^(?:INR )?(-?)([\d,]+)(?:\.(\d{2}))?$/.exec(text.trim())
  if (match === null) throw new Error(`Cannot read the amount ${JSON.stringify(text)}`)
  const [, sign, rupees, paise] = match
  const value = Number(rupees!.replace(/,/g, "")) * 100 + Number(paise ?? "0")
  return sign === "-" ? -value : value
}

const nonZero = (rows: ReadonlyArray<readonly [string, number]>) =>
  rows.filter(([, v]) => v !== 0).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))

/** Balances by account as hledger computes them. */
const hledgerBalances = (journal: string) => {
  const csv = run("hledger", ["-f", "-", "bal", "-O", "csv", "--no-total", "--flat"], journal)
  const rows = csv.trim().split("\n").slice(1).filter((l) => l !== "").map((line) => {
    const match = /^"(.*)","(.*)"$/.exec(line)
    if (match === null) throw new Error(`Cannot read the hledger row ${line}`)
    return [match[1]!, parseAmount(match[2]!)] as const
  })
  return nonZero(rows)
}

/** Balances by account as GNU Ledger computes them, with strict checks on. */
const ledgerBalances = (journal: string) => {
  const out = run("ledger", [
    "-f",
    "-",
    "--strict",
    "--pedantic",
    "bal",
    "--flat",
    "--no-total",
    "--balance-format",
    "%(account)\t%(scrub(display_amount))\n",
  ], journal)
  const rows = out.split("\n").filter((l) => l.trim() !== "").map((line) => {
    const [account, amount] = line.split("\t")
    return [account!, parseAmount(amount!)] as const
  })
  return nonZero(rows)
}

const hledgerCheck = (journal: string) => run("hledger", ["-f", "-", "check", "--strict"], journal)

const egreBalances = (balances: ReadonlyMap<string, number>, prefix = "") =>
  nonZero([...balances].map(([a, v]) => [prefix + a, v] as const))

/** Rows of RFC 4180 CSV, as hledger writes it. */
const parseCsv = (text: string): Array<Array<string>> => {
  const rows: Array<Array<string>> = []
  let row: Array<string> = []
  let field = ""
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"'
        i++
      } else if (c === '"') quoted = false
      else field += c
    } else if (c === '"') quoted = true
    else if (c === ",") {
      row.push(field)
      field = ""
    } else if (c === "\n") {
      row.push(field)
      rows.push(row)
      row = []
      field = ""
    } else field += c
  }
  if (field !== "" || row.length > 0) rows.push([...row, field])
  return rows
}

const pick = Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 })))
const prefix = Arbitrary.schema(Schema.Literals(["", "coorg", "lgr-2027"]))

describe("the Ledger export", () => {
  it.prop(
    "hledger and Ledger read the full books with the same balances as Egre, and the strict checks pass",
    [ledger(30), prefix],
    ([l, p]) => {
      const journal = exportJournal(l.entries, {
        header: ["Egre export: generated ledger", "View: full books"],
        ...(p === "" ? {} : { accountPrefix: p as Slug }),
      })
      const expected = egreBalances(accountBalances(l.entries), p === "" ? "" : `${p}:`)
      hledgerCheck(journal)
      expect(hledgerBalances(journal)).toEqual(expected)
      expect(ledgerBalances(journal)).toEqual(expected)
    },
    options,
  )

  it.prop(
    "a participant's export passes the same checks, and its non-member balances equal the full export's",
    [ledger(30), pick],
    ([l, k]) => {
      const viewer = l.members[k % l.members.length]!
      const full = exportJournal(l.entries)
      const mine = exportParticipantJournal(l.entries, viewer.handle, { header: [`View: participant ${viewer.handle}`] })
      hledgerCheck(mine)
      const fromHledger = hledgerBalances(mine)
      expect(ledgerBalances(mine)).toEqual(fromHledger)
      const notMember = (rows: ReadonlyArray<readonly [string, number]>) => rows.filter(([a]) => !isMemberAccount(a))
      expect(notMember(fromHledger)).toEqual(notMember(hledgerBalances(full)))
      for (const [account] of fromHledger) {
        if (isMemberAccount(account)) {
          expect([`Assets:Members:${viewer.handle}`, "Assets:Members:others"]).toContain(account)
        }
      }
    },
    options,
  )

  it.prop(
    "amounts are written so that both tools read back the same number of paise",
    [Arbitrary.array(
      Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: -9e15, maximum: 9e15 }))),
      { minLength: 1, maxLength: 20 },
    )],
    ([amounts]) => {
      const lines = amounts.flatMap((a, i) => [
        "",
        `2027-01-01 * Test ${i}`,
        `    Assets:Bank:a${i}  ${formatAmount(a as Paise)}`,
        `    Equity:Opening  ${formatAmount(-a as Paise)}`,
      ])
      const accounts = amounts.map((_, i) => `account Assets:Bank:a${i}`)
      const journal = ["commodity INR", "    format INR 1,000.00", ...accounts, "account Equity:Opening", ...lines]
        .join("\n") + "\n"
      // Added as bigint: the sum must itself be exact for the check to mean anything.
      const sum = amounts.reduce((s, a) => s + BigInt(a), 0n)
      if (sum > BigInt(Number.MAX_SAFE_INTEGER) || sum < -BigInt(Number.MAX_SAFE_INTEGER)) return
      const expected = nonZero([
        ...amounts.map((a, i) => [`Assets:Bank:a${i}`, a] as const),
        ["Equity:Opening", -Number(sum)] as const,
      ])
      expect(hledgerBalances(journal)).toEqual(expected)
      expect(ledgerBalances(journal)).toEqual(expected)
    },
    { ...options, arbitrary: { runs: runs(20) } },
  )

  it.prop(
    "both tools read back each payee and memo as written, with no transaction code and the entry number",
    [ledger(30)],
    ([l]) => {
      const journal = exportJournal(l.entries)
      const expected = l.entries.map((e) => {
        const memo = journalText(e.memo)
        return `${journalPayee(e.payee)}${memo === "" ? "" : ` | ${memo}`}`
      })
      // hledger: one row per posting, sorted by date. Key each transaction by
      // its egre-entry tag.
      const rows = parseCsv(run("hledger", ["-f", "-", "print", "-O", "csv"], journal)).slice(1)
      const fromHledger = new Map<number, readonly [code: string, description: string]>()
      for (const r of rows) {
        const seq = /egre-entry: (\d+)/.exec(r[6]!)
        if (seq === null) throw new Error(`No entry number in ${JSON.stringify(r)}`)
        fromHledger.set(Number(seq[1]), [r[4]!, r[5]!])
      }
      expect(l.entries.map((e) => fromHledger.get(e.seq))).toEqual(expected.map((d) => ["", d]))
      // Ledger: payee, code and the egre-entry tag of each transaction.
      const out = run("ledger", [
        "-f",
        "-",
        "--strict",
        "--pedantic",
        "reg",
        "--format",
        "%(xact.beg_line)\t%(payee)\t%(code)\t%(tag(\"egre-entry\"))\n",
      ], journal)
      const byLine = new Map<string, Array<string>>()
      for (const line of out.split("\n").filter((x) => x !== "")) {
        const [at, ...rest] = line.split("\t")
        if (!byLine.has(at!)) byLine.set(at!, rest)
      }
      const fromLedger = [...byLine.values()]
      expect(fromLedger.map((r) => r[0])).toEqual(expected)
      expect(fromLedger.map((r) => r[1])).toEqual(expected.map(() => ""))
      expect(fromLedger.map((r) => r[2])).toEqual(l.entries.map((e) => String(e.seq)))
    },
    options,
  )
})
