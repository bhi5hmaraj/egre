import { Schema } from "effect"

// An amount in paise: an integer, never a float (D26). One currency, INR (D13).
export const Paise = Schema.Int.pipe(Schema.brand("Paise"))
export type Paise = typeof Paise.Type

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

// An account path such as "Assets:Members:asha" or "Expenses:Accommodation".
// Segments start with a letter or digit and hold letters, digits and "-".
export const AccountPath = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^(Assets|Liabilities|Income|Expenses|Equity)(:[A-Za-z0-9][A-Za-z0-9-]*)+$/)),
  Schema.brand("AccountPath"),
)
export type AccountPath = typeof AccountPath.Type

// A calendar date in the ledger's time zone, as YYYY-MM-DD (D32).
export const CalendarDate = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/)),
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
