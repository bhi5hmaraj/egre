import { type Paise, Weight } from "@egre/domain"
import { Schema } from "effect"

/**
 * A weight in a split: a positive Weight, or 0 for someone who is listed but
 * takes no share. A member with weight 0 always gets 0 (docs/testing.md).
 */
export const ShareWeight = Schema.Union([Weight, Schema.Literal(0)])
export type ShareWeight = typeof ShareWeight.Type

const toPaise = (n: bigint): Paise => {
  const value = Number(n)
  if (!Number.isSafeInteger(value)) throw new RangeError(`Share ${n} is not a safe integer`)
  return value as Paise
}

/**
 * Splits `total` paise by `weights` with the largest-remainder method (D61).
 *
 * Each share is first rounded towards zero. The paise left over then go, one
 * at a time, to the shares with the largest remainders. Ties go to the
 * earlier weight in the array, so the caller's member order decides them.
 *
 * - The shares sum exactly to `total`.
 * - Each share is within one paisa of its exact value, `total * w / sum(w)`.
 * - A weight of 0 gets 0.
 * - A negative total is split as its absolute value, then negated, so the
 *   rounding is the same for a charge and its refund.
 *
 * The arithmetic uses bigint, so `total * weight` never loses precision.
 *
 * Throws a RangeError (a defect) if `weights` is empty, if a weight is not a
 * non-negative safe integer, or if every weight is 0 while `total` is not 0.
 * Callers that take weights from people check this first.
 */
export const splitByWeights = (total: Paise, weights: ReadonlyArray<ShareWeight>): ReadonlyArray<Paise> => {
  if (!Number.isSafeInteger(total)) throw new RangeError(`Total ${total} is not a safe integer`)
  if (weights.length === 0) throw new RangeError("Cannot split among no one")
  for (const w of weights) {
    if (!Number.isSafeInteger(w) || w < 0) throw new RangeError(`Weight ${w} is not a non-negative safe integer`)
  }
  const sumWeights = weights.reduce((s, w) => s + BigInt(w), 0n)
  if (sumWeights === 0n) {
    if (total === 0) return weights.map(() => 0 as Paise)
    throw new RangeError("Cannot split a non-zero total when every weight is 0")
  }

  const negative = total < 0
  const amount = BigInt(negative ? -total : total)

  const base: Array<bigint> = []
  const remainders: Array<bigint> = []
  let allocated = 0n
  for (const w of weights) {
    const product = amount * BigInt(w)
    const share = product / sumWeights
    base.push(share)
    remainders.push(product % sumWeights)
    allocated += share
  }

  // Fewer than weights.length paise are left over, because each remainder is
  // below sumWeights. Every one of them goes to a share with a remainder
  // above 0, so a weight of 0 never gets one.
  let leftover = Number(amount - allocated)
  const order = weights.map((_, i) => i)
  order.sort((i, j) => {
    const ri = remainders[i]!
    const rj = remainders[j]!
    if (ri !== rj) return ri > rj ? -1 : 1
    return i - j
  })
  for (const i of order) {
    if (leftover === 0) break
    base[i] = base[i]! + 1n
    leftover -= 1
  }

  return base.map((share) => toPaise(negative ? -share : share))
}

/**
 * Splits `total` equally among `count` people: the same as splitting with
 * every weight 1.
 */
export const splitEqually = (total: Paise, count: number): ReadonlyArray<Paise> =>
  splitByWeights(total, Array.from({ length: count }, () => 1 as Weight))
