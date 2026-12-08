import { Schema } from "effect"

// The expected failures of the books (D54). Each one maps to one HTTP status
// and one problem type at the edge.

export class Unbalanced extends Schema.TaggedError<Unbalanced>()("Unbalanced", {
  sum: Schema.Int,
}) {}

export class InvalidEntry extends Schema.TaggedError<InvalidEntry>()("InvalidEntry", {
  message: Schema.String,
}) {}

export class PeriodClosed extends Schema.TaggedError<PeriodClosed>()("PeriodClosed", {
  ledgerId: Schema.String,
}) {}
