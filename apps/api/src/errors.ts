// Every expected failure of a command, and the HTTP status it becomes (D54).
// The status table is one exhaustive Match: a new error in DomainError does
// not compile until it has a status here, and `domainErrors` below must list
// its schema or the completeness check fails.
import { InvalidEntry, PeriodClosed, Unbalanced } from "@egre/accounting"
import {
  Conflict,
  Forbidden,
  IdempotencyConflict,
  InvalidInput,
  InviteUnusable,
  NotFound,
  StaleVersion,
  Unauthenticated,
} from "@egre/domain"
import { Effect, Match, Schema } from "effect"
import { HttpApiSchema } from "effect/http-api"

export type DomainError =
  | Forbidden
  | NotFound
  | InvalidInput
  | InvalidEntry
  | Unbalanced
  | Conflict
  | IdempotencyConflict
  | StaleVersion
  | Unauthenticated
  | InviteUnusable
  | PeriodClosed

export type DomainErrorTag = DomainError["_tag"]

export const statusOf = (tag: DomainErrorTag): number =>
  Match.value(tag).pipe(
    Match.when("Forbidden", () => 403),
    Match.when("NotFound", () => 404),
    Match.when("InvalidInput", () => 422),
    Match.when("InvalidEntry", () => 422),
    Match.when("Unbalanced", () => 422),
    Match.when("Conflict", () => 409),
    Match.when("IdempotencyConflict", () => 409),
    Match.when("StaleVersion", () => 409),
    Match.when("PeriodClosed", () => 409),
    Match.when("Unauthenticated", () => 401),
    Match.when("InviteUnusable", () => 410),
    Match.exhaustive,
  )

// The error schemas, each carrying its status for HttpApi and OpenAPI.
export const UnauthenticatedError = Unauthenticated.pipe(HttpApiSchema.status(statusOf("Unauthenticated")))
export const InvalidInputError = InvalidInput.pipe(HttpApiSchema.status(statusOf("InvalidInput")))

export const domainErrors = [
  Forbidden.pipe(HttpApiSchema.status(statusOf("Forbidden"))),
  NotFound.pipe(HttpApiSchema.status(statusOf("NotFound"))),
  InvalidInputError,
  InvalidEntry.pipe(HttpApiSchema.status(statusOf("InvalidEntry"))),
  Unbalanced.pipe(HttpApiSchema.status(statusOf("Unbalanced"))),
  Conflict.pipe(HttpApiSchema.status(statusOf("Conflict"))),
  IdempotencyConflict.pipe(HttpApiSchema.status(statusOf("IdempotencyConflict"))),
  StaleVersion.pipe(HttpApiSchema.status(statusOf("StaleVersion"))),
  PeriodClosed.pipe(HttpApiSchema.status(statusOf("PeriodClosed"))),
  UnauthenticatedError,
  InviteUnusable.pipe(HttpApiSchema.status(statusOf("InviteUnusable"))),
] as const

// Fails to compile when an error of DomainError has no schema above.
type Listed = (typeof domainErrors)[number]["Type"]
const listsEveryError: [Exclude<DomainError, Listed>] extends [never] ? true : never = true
void listsEveryError

const isDomainError: (u: unknown) => u is DomainError = Schema.is(Schema.Union(domainErrors))

// At the edge, anything a command fails with is either a DomainError, which
// becomes its status, or a bug, which becomes a defect and a 500 (D54).
export const narrowFailure = <A, R>(self: Effect.Effect<A, unknown, R>): Effect.Effect<A, DomainError, R> =>
  Effect.catch(self, (error) => (isDomainError(error) ? Effect.fail(error) : Effect.die(error)))
