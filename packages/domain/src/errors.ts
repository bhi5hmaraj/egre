import { Schema } from "effect"

// Expected failures (D54). Each one maps to one HTTP status and one problem
// type at the edge.

export class Unbalanced extends Schema.TaggedError<Unbalanced>()("Unbalanced", {
  sum: Schema.Int,
}) {}

export class InvalidEntry extends Schema.TaggedError<InvalidEntry>()("InvalidEntry", {
  message: Schema.String,
}) {}

export class PeriodClosed extends Schema.TaggedError<PeriodClosed>()("PeriodClosed", {
  ledgerId: Schema.String,
}) {}

export class StaleVersion extends Schema.TaggedError<StaleVersion>()("StaleVersion", {
  resource: Schema.String,
  id: Schema.String,
}) {}

export class Forbidden extends Schema.TaggedError<Forbidden>()("Forbidden", {
  action: Schema.String,
  object: Schema.String,
}) {}

export class NotFound extends Schema.TaggedError<NotFound>()("NotFound", {
  resource: Schema.String,
  id: Schema.String,
}) {}

export class Conflict extends Schema.TaggedError<Conflict>()("Conflict", {
  message: Schema.String,
}) {}

export class IdempotencyConflict extends Schema.TaggedError<IdempotencyConflict>()("IdempotencyConflict", {
  key: Schema.String,
}) {}

export class InvalidInput extends Schema.TaggedError<InvalidInput>()("InvalidInput", {
  message: Schema.String,
}) {}

export const InviteProblem = Schema.Literals(["expired", "revoked", "claimed", "unknown"])
export type InviteProblem = typeof InviteProblem.Type

export class InviteUnusable extends Schema.TaggedError<InviteUnusable>()("InviteUnusable", {
  reason: InviteProblem,
}) {}

export class Unauthenticated extends Schema.TaggedError<Unauthenticated>()("Unauthenticated", {}) {}
