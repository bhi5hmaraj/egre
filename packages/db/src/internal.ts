import { Effect, Schema } from "effect"
import { SqlError } from "effect/sql/SqlError"

// Small helpers shared by the database services.

// A unique violation on the named constraint or unique index.
export const isUniqueViolation =
  (constraint: string) =>
  (e: unknown): boolean =>
    e instanceof SqlError && e.reason._tag === "UniqueViolation" && e.reason.constraint === constraint

// A foreign key violation (SQLSTATE 23503) naming the constraint.
export const isForeignKeyViolation =
  (constraint: string) =>
  (e: unknown): boolean => {
    if (!(e instanceof SqlError) || e.reason._tag !== "ConstraintError") return false
    const cause = e.reason.cause as { readonly code?: unknown; readonly constraint?: unknown } | undefined
    return cause?.code === "23503" && cause.constraint === constraint
  }

// Decodes the first row returned by a write, or fails with `onEmpty`. A
// decoding failure is a defect: the database broke its own schema.
export const firstRow = <S extends Schema.Top & { readonly DecodingServices: never }, E>(
  schema: S,
  rows: ReadonlyArray<unknown>,
  onEmpty: () => E,
): Effect.Effect<S["Type"], E> =>
  rows.length === 0 ? Effect.fail(onEmpty()) : Effect.orDie(Schema.decodeUnknownEffect(schema)(rows[0]))
