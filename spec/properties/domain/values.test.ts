// The branded values in packages/domain accept exactly what the requirement
// allows (D59: parse at the boundary, then trust the type).

import { describe, expect, it } from "@effect/vitest"
import { CalendarDate, Handle, Slug, UserId } from "@egre/domain"
import { Arbitrary, Schema } from "effect"
import { runs } from "../../accounting/ledger/generators.ts"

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

describe("UserId", () => {
  const isUserId = Schema.is(UserId)
  // OpenFGA writes a user as `user:<id>`: ":" and "#" would change what the
  // tuple names, whitespace is not allowed, and `user:*` is every user.
  const forbidden = /[:#*\s]/

  it.prop(
    "accepts a non-empty string exactly when it has no character OpenFGA forbids",
    [Arbitrary.schema(Schema.String)],
    ([text]) => {
      expect(isUserId(text)).toBe(text.length > 0 && !forbidden.test(text))
    },
    options,
  )

  it("refuses ids that would break an OpenFGA tuple", () => {
    for (const text of ["", "a:b", "user:x", "a#b", "member#user", "a b", "a\tb", "a\nb", "*"]) {
      expect(isUserId(text), JSON.stringify(text)).toBe(false)
    }
  })

  it("accepts ids a sign-in provider gives", () => {
    for (const text of ["tara", "user-asha", "aB3xY9kLmN0pQ", "0192f3a4-5b6c-7d8e-9f01-23456789abcd", "a.b_c@d"]) {
      expect(isUserId(text), text).toBe(true)
    }
  })
})

describe("Handle", () => {
  const isHandle = Schema.is(Handle)

  it.prop("a handle is a slug other than \"others\"", [Arbitrary.schema(Slug)], ([slug]) => {
    expect(isHandle(slug)).toBe(slug !== "others")
  }, options)

  it("refuses the handle a participant's view uses for everyone else", () => {
    expect(isHandle("others")).toBe(false)
    expect(isHandle("asha")).toBe(true)
    expect(isHandle("others-2")).toBe(true)
  })
})
