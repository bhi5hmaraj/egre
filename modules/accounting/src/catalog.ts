// Accounting's commands: names, inputs and outputs (D70, D76). The bodies
// are in src/commands/. The app composes this catalog with the core's.
import { Limit, OnSpace } from "@egre/commands"
import { EntryId, LedgerId, MemberId } from "@egre/domain"
import { Schema } from "effect"
import { EntryForm } from "./forms.ts"
import { AccountBalance, Entry, Insights, Ledger, MemberBalance } from "./records.ts"
import { EntrySeq, Paise } from "./values.ts"

// The input field of a command on one ledger.
export const OnLedger = { ledgerId: LedgerId }

// A suggested transfer that clears balances (D61).
export class Settlement extends Schema.Class<Settlement>("Settlement")({
  from: MemberId,
  to: MemberId,
  amount: Paise,
}) {}

export const AccountingCatalog = {
  // Opens a space's books (D74): accounting's `enable` command, which the core
  // runs nested when a space turns accounting on (D76).
  "ledger.open": {
    effects: ["admin"],
    input: Schema.Struct(OnSpace),
    success: Ledger,
  },
  // Posts money from a form. The ledger core builds the postings (D61).
  "entry.record": {
    effects: ["post"],
    input: Schema.Struct({ ...OnLedger, form: EntryForm }),
    success: Entry,
  },
  // Posts the negation of an entry, with a reason (D11).
  "entry.reverse": {
    effects: ["post"],
    input: Schema.Struct({ ...OnLedger, entryId: EntryId, reason: Schema.NonEmptyString }),
    success: Entry,
  },
  "entry.list": {
    effects: ["read"],
    input: Schema.Struct({ ...OnLedger, afterSeq: Schema.optional(EntrySeq), limit: Schema.optional(Limit) }),
    success: Schema.Array(Entry),
  },
  "balances.get": {
    effects: ["read"],
    input: Schema.Struct(OnLedger),
    success: Schema.Struct({
      accounts: Schema.Array(AccountBalance),
      members: Schema.Array(MemberBalance),
      settlements: Schema.Array(Settlement),
    }),
  },
  // The numbers behind the event page's charts (docs/spec.md, Views).
  "ledger.insights": {
    effects: ["read"],
    input: Schema.Struct(OnLedger),
    success: Insights,
  },
  // The whole ledger as a Ledger/hledger journal.
  "ledger.export": {
    effects: ["read"],
    input: Schema.Struct(OnLedger),
    success: Schema.Struct({ journal: Schema.String }),
  },
} as const

export type AccountingCommandName = keyof typeof AccountingCatalog
