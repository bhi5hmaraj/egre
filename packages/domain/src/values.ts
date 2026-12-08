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

// A short lowercase name used in URLs and in account paths, such as "asha".
export const Slug = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,39}$/)),
  Schema.brand("Slug"),
)
export type Slug = typeof Slug.Type

// A participant's view sums other people's member accounts into
// Assets:Members:others (docs/accounting.md, "Ledger export"), so no member
// may have this handle.
export const OTHERS_HANDLE = "others"

// A member's handle: the last segment of their accounts, such as "asha" in
// "Assets:Members:asha". A Slug, but never "others".
export const Handle = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,39}$/),
    Schema.makeFilter((s: string) => s !== OTHERS_HANDLE, { expected: `a handle other than "${OTHERS_HANDLE}"` }),
  ),
  Schema.brand("Handle"),
)
export type Handle = typeof Handle.Type

// An account path such as "Assets:Members:asha" or "Expenses:Accommodation".
// Segments start with a letter or digit and hold letters, digits and "-".
export const AccountPath = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^(Assets|Liabilities|Income|Expenses|Equity)(:[A-Za-z0-9][A-Za-z0-9-]*)+$/)),
  Schema.brand("AccountPath"),
)
export type AccountPath = typeof AccountPath.Type

const isLeapYear = (year: number): boolean => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)

// Whether a YYYY-MM-DD string names a day that exists: year 1 or later, and a
// day the month has.
const isRealDay = (text: string): boolean => {
  const [year, month, day] = text.split("-").map(Number) as [number, number, number]
  const daysInMonth = month === 2 ? (isLeapYear(year) ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31
  return year >= 1 && day <= daysInMonth
}

// A calendar date in the ledger's time zone, as YYYY-MM-DD (D32). Only days
// that exist: not 2027-02-31, not year 0000.
export const CalendarDate = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/),
    Schema.makeFilter(isRealDay, { expected: "a day that exists" }),
  ),
  Schema.brand("CalendarDate"),
)
export type CalendarDate = typeof CalendarDate.Type

export const Email = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)),
  Schema.brand("Email"),
)
export type Email = typeof Email.Type

// A category of spending, used as the last segment of an Expenses account,
// such as "Accommodation" or "Food".
export const Category = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[A-Z][A-Za-z0-9-]{0,39}$/)),
  Schema.brand("Category"),
)
export type Category = typeof Category.Type

// A client's Idempotency-Key (D32): 1 to 255 printable ASCII characters. It
// is stored and indexed with the command log row, so its size is bounded.
export const IdempotencyKey = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[\x20-\x7E]{1,255}$/)),
  Schema.brand("IdempotencyKey"),
)
export type IdempotencyKey = typeof IdempotencyKey.Type
