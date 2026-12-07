// Splitting by largest remainder (D61, docs/accounting.md "Rounding").

import { describe, expect, it } from "@effect/vitest"
import type { Paise, Weight } from "@egre/domain"
import { type ShareWeight, splitByWeights, splitEqually } from "@egre/ledger"
import { Arbitrary, Schema } from "effect"
import { runs, shareWeight, total, weights } from "./generators.ts"

const options = { arbitrary: { runs: runs(300) } }
const sumOf = (xs: ReadonlyArray<number>) => xs.reduce((s, x) => s + BigInt(x), 0n)
const abs = (n: bigint) => (n < 0n ? -n : n)

describe("splitting", () => {
  it.prop("the shares sum exactly to the total", { total, weights }, ({ total, weights }) => {
    expect(sumOf(splitByWeights(total, weights))).toBe(BigInt(total))
  }, options)

  it.prop("there is one share per weight", { total, weights }, ({ total, weights }) => {
    expect(splitByWeights(total, weights)).toHaveLength(weights.length)
  }, options)

  it.prop(
    "each share differs from its exact value by less than one paisa",
    { total, weights },
    ({ total, weights }) => {
      const shares = splitByWeights(total, weights)
      const w = sumOf(weights)
      // |share - total * weight / W| < 1, multiplied through by W.
      shares.forEach((share, i) => {
        expect(abs(BigInt(share) * w - BigInt(total) * BigInt(weights[i]!)) < w).toBe(true)
      })
    },
    options,
  )

  it.prop("the result is the same on every run", { total, weights }, ({ total, weights }) => {
    expect(splitByWeights(total, [...weights])).toEqual(splitByWeights(total, [...weights]))
  }, options)

  it.prop(
    "ties go by member order: of two equal weights, the earlier never gets less",
    { total, weights },
    ({ total, weights }) => {
      const shares = splitByWeights(total, weights)
      for (let i = 0; i < weights.length; i++) {
        for (let j = i + 1; j < weights.length; j++) {
          if (weights[i] !== weights[j]) continue
          // For a negative total the extra paisa makes a share more negative.
          if (total >= 0) expect(shares[i]!).toBeGreaterThanOrEqual(shares[j]!)
          else expect(shares[i]!).toBeLessThanOrEqual(shares[j]!)
        }
      }
    },
    options,
  )

  it.prop(
    "the extra paise go to the largest remainders",
    { total, weights },
    ({ total, weights }) => {
      const shares = splitByWeights(total, weights)
      const w = sumOf(weights)
      const t = abs(BigInt(total))
      const sign = total < 0 ? -1n : 1n
      const floor = weights.map((x) => (t * BigInt(x)) / w)
      const rem = weights.map((x) => (t * BigInt(x)) % w)
      const extra = shares.map((s, i) => BigInt(s) * sign - floor[i]!)
      extra.forEach((e) => expect(e === 0n || e === 1n).toBe(true))
      // Nobody who got the extra paisa has a smaller remainder than someone who did not.
      for (let i = 0; i < weights.length; i++) {
        for (let j = 0; j < weights.length; j++) {
          if (extra[i] === 1n && extra[j] === 0n) expect(rem[i]! >= rem[j]!).toBe(true)
        }
      }
    },
    options,
  )

  it.prop(
    "equal weights give shares that differ by at most one paisa",
    {
      total,
      count: Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
      weight: Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1e6 }))),
    },
    ({ count, total, weight }) => {
      const shares = splitByWeights(total, Array.from({ length: count }, () => weight as Weight))
      expect(Math.max(...shares) - Math.min(...shares)).toBeLessThanOrEqual(1)
      expect(splitEqually(total, count)).toEqual(shares)
    },
    options,
  )

  it.prop(
    "a member with weight zero gets zero",
    { total, weights, extra: Arbitrary.array(shareWeight, { maxLength: 5 }) },
    ({ extra, total, weights }) => {
      const all = [...weights, 0 as const, ...extra]
      splitByWeights(total, all).forEach((share, i) => {
        if (all[i] === 0) expect(share).toBe(0)
      })
    },
    options,
  )

  it.prop(
    "splitting a negated total negates every share",
    { total, weights },
    ({ total, weights }) => {
      const negated = splitByWeights(-total as Paise, weights)
      expect(negated.map((s) => (s === 0 ? 0 : -s))).toEqual(splitByWeights(total, weights).map((s) => s))
    },
    options,
  )

  it.prop(
    "scaling every weight by the same factor does not change the split",
    { total, weights, factor: Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 1000 }))) },
    ({ factor, total, weights }) => {
      const scaled = weights.map((w) => (w * factor) as ShareWeight)
      expect(splitByWeights(total, scaled)).toEqual(splitByWeights(total, weights))
    },
    options,
  )

  it("matches the example in docs/accounting.md: ₹100 three ways is 3334, 3333, 3333", () => {
    expect(splitEqually(10000 as Paise, 3)).toEqual([3334, 3333, 3333])
  })
})
