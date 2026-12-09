import { Effect, Schema } from "effect"
import { SqlError } from "effect/sql/SqlError"

// Small helpers shared by the database services.

// A unique violation on the named constraint or unique index.
export const isUniqueViolation =
  (constraint: string) =>
  (e: unknown): boolean =>
    e instanceof SqlError && e.reason._tag === "UniqueViolation" && e.reason.constraint === constraint

// An integrity violation (SQLSTATE class 23) with this code, naming the
// constraint, or for a not-null violation the column.
const isViolation =
  (code: string, field: "constraint" | "column", name: string) =>
  (e: unknown): boolean => {
    if (!(e instanceof SqlError) || e.reason._tag !== "ConstraintError") return false
    const cause = e.reason.cause as { readonly code?: unknown; readonly constraint?: unknown; readonly column?: unknown } | undefined
    return cause?.code === code && cause[field] === name
  }

// A foreign key violation (SQLSTATE 23503) naming the constraint.
export const isForeignKeyViolation = (constraint: string) => isViolation("23503", "constraint", constraint)

// A check violation (SQLSTATE 23514) naming the constraint, from a CHECK or
// from a trigger that raises one.
export const isCheckViolation = (constraint: string) => isViolation("23514", "constraint", constraint)

// A not-null violation (SQLSTATE 23502) on the column.
export const isNotNullViolation = (column: string) => isViolation("23502", "column", column)

// Decodes the first row returned by a write, or fails with `onEmpty`. A
// decoding failure is a defect: the database broke its own schema.
export const firstRow = <S extends Schema.Top & { readonly DecodingServices: never }, E>(
  schema: S,
  rows: ReadonlyArray<unknown>,
  onEmpty: () => E,
): Effect.Effect<S["Type"], E> =>
  rows.length === 0 ? Effect.fail(onEmpty()) : Effect.orDie(Schema.decodeUnknownEffect(schema)(rows[0]))
