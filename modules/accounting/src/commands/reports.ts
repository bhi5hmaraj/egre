import { check } from "@egre/commands"
import { Spaces } from "@egre/db"
import { Conflict, type MemberId, NotFound } from "@egre/domain"
import { Effect } from "effect"
import { AccountingObj } from "../authz.ts"
import { Settlement } from "../catalog.ts"
import { BooksReader, defineAccountingCommand } from "../contract.ts"
import { exportJournal, isMemberAccount, suggestSettlements } from "../ledger/index.ts"
import { Ledgers } from "../Ledgers.ts"
import type { Paise } from "../values.ts"
import { type In, onLedger, shapeOf } from "./shared.ts"

export const balancesGet = defineAccountingCommand({
  ...shapeOf("balances.get"),
  doc: "The balance of every account and every member in an event, and the transfers between members that would clear their balances (D61). Shows each member's position, so it needs the right to see member detail. Conflict: a balance is too large to show exactly.",
  errors: [Conflict],
  scopeOf: onLedger,
  permission: check("can_view_member_detail", (input: In<"balances.get">) => AccountingObj.ledger(input.ledgerId)),
  run: Effect.fn("balances.get")(function* (input: In<"balances.get">) {
    const books = yield* BooksReader
    const accounts = yield* books.accountBalances(input.ledgerId)
    const members = yield* books.memberBalances(input.ledgerId)
    // What each member owes the ledger (positive) or is owed (negative).
    // Money a member holds for the ledger (custody) is not a debt.
    const owed = new Map<MemberId, Paise>(
      members.filter((b) => isMemberAccount(b.account)).map((b) => [b.memberId, b.amount]),
    )
    const settlements = suggestSettlements(owed).transfers.map((t) => new Settlement(t))
    return { accounts, members, settlements }
  }),
})

export const ledgerInsights = defineAccountingCommand({
  ...shapeOf("ledger.insights"),
  doc: "The numbers behind an event's charts, summed from its posted entries: money in by source, spending by category and over time, what is left in the bank and in cash, and each member's paid, share and net. A reversal cancels the entry it reverses. Shows each member's position, so it needs the right to see member detail, as balances.get does. Conflict: a total is too large to show exactly.",
  errors: [Conflict],
  scopeOf: onLedger,
  permission: check("can_view_member_detail", (input: In<"ledger.insights">) => AccountingObj.ledger(input.ledgerId)),
  run: Effect.fn("ledger.insights")(function* (input: In<"ledger.insights">) {
    const books = yield* BooksReader
    return yield* books.insights(input.ledgerId)
  }),
})

export const ledgerExport = defineAccountingCommand({
  ...shapeOf("ledger.export"),
  doc: "The full books of an event as a journal that hledger and GNU Ledger read (D8).",
  errors: [NotFound],
  scopeOf: onLedger,
  permission: check("can_export_full", (input: In<"ledger.export">) => AccountingObj.ledger(input.ledgerId)),
  run: Effect.fn("ledger.export")(function* (input: In<"ledger.export">) {
    const ledgers = yield* Ledgers
    const spaces = yield* Spaces
    const books = yield* BooksReader
    const ledger = yield* ledgers.get(input.ledgerId)
    // The books are named after their space (D74).
    const space = yield* spaces.get(ledger.spaceId).pipe(Effect.orDie)
    const entries = yield* books.list(input.ledgerId)
    return { journal: exportJournal(entries, { header: [space.name] }) }
  }),
})
