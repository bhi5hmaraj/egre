import { Uuid } from "@egre/domain"
import { Schema } from "effect"

// An amount in paise: an integer, never a float (D26). One currency, INR (D13).
export const Paise = Schema.Int.pipe(Schema.brand("Paise"))
export type Paise = typeof Paise.Type

// The most one amount or one stored posting may be, either way: 10^12 paise,
// ₹1,000 crore (D26). Far beyond any event, and it keeps a ledger's totals
// far inside the numbers JavaScript adds exactly. Postgres checks it too.
export const maxPostingPaise = 1_000_000_000_000

// A positive weight for splitting.
export const Weight = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(1)), Schema.brand("Weight"))
export type Weight = typeof Weight.Type

// A weight in a split: a positive Weight, or 0 for someone who is listed but
// takes no share. A member with weight 0 always gets 0 (docs/testing.md).
export const ShareWeight = Schema.Union([Weight, Schema.Literal(0)])
export type ShareWeight = typeof ShareWeight.Type

// The number of an entry in its ledger: 1, 2, 3 and so on, with no gaps (D3).
export const EntrySeq = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(1)), Schema.brand("EntrySeq"))
export type EntrySeq = typeof EntrySeq.Type

// An account path such as "Assets:Members:asha" or "Expenses:Accommodation".
// Segments start with a letter or digit and hold letters, digits and "-".
export const AccountPath = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^(Assets|Liabilities|Income|Expenses|Equity)(:[A-Za-z0-9][A-Za-z0-9-]*)+$/)),
  Schema.brand("AccountPath"),
)
export type AccountPath = typeof AccountPath.Type

// A category of spending, used as the last segment of an Expenses account,
// such as "Accommodation" or "Food".
export const Category = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[A-Z][A-Za-z0-9-]{0,39}$/)),
  Schema.brand("Category"),
)
export type Category = typeof Category.Type

// A receipt or statement issued to one person, and an uploaded bank
// statement. Their ids are UUIDs, like every id that reaches OpenFGA (D32).
export const ReceiptId = Uuid.pipe(Schema.brand("ReceiptId"))
export type ReceiptId = typeof ReceiptId.Type
export const BankImportId = Uuid.pipe(Schema.brand("BankImportId"))
export type BankImportId = typeof BankImportId.Type
