// The branded values in packages/domain accept exactly what the requirement
// allows (D59: parse at the boundary, then trust the type).

import { describe, expect, it } from "@effect/vitest"
import { CalendarDate } from "@egre/domain"
import { Arbitrary, Schema } from "effect"
import { runs } from "../ledger/generators.ts"

const options = { arbitrary: { runs: runs(500) } }
const intBetween = (minimum: number, maximum: number) =>
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })))
const pad = (n: number, width: number) => String(n).padStart(width, "0")

describe("CalendarDate", () => {
  const isDate = Schema.is(CalendarDate)

  // The oracle: JavaScript's own calendar. setUTCFullYear, unlike the Date
  // constructor, does not move years 0 to 99 into the 1900s.
  const exists = (year: number, month: number, day: number): boolean => {
    const d = new Date(0)
    d.setUTCFullYear(year, month - 1, day)
    return year >= 1 && d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day
  }

  it.prop(
    "accepts a YYYY-MM-DD string exactly when the day exists",
    { year: intBetween(0, 9999), month: intBetween(0, 13), day: intBetween(0, 32) },
    ({ day, month, year }) => {
      expect(isDate(`${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`)).toBe(exists(year, month, day))
    },
    options,
  )

  it("refuses impossible dates", () => {
    for (const text of ["2027-02-31", "2027-02-29", "1900-02-29", "2027-04-31", "0000-01-01", "2027-13-01", "2027-00-10"]) {
      expect(isDate(text), text).toBe(false)
    }
  })

  it("accepts leap days and month ends", () => {
    for (const text of ["2024-02-29", "2000-02-29", "2027-01-31", "2027-04-30", "0001-01-01", "9999-12-31"]) {
      expect(isDate(text), text).toBe(true)
    }
  })
})
