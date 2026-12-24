// Money in the app is an integer number of paise (D26). These turn it into
// rupees for people, with Indian digit grouping (₹1,50,000.00), and read
// what people type back into paise, without floating point.

// 150000 -> "1,50,000": the last three digits, then groups of two.
const groupIndian = (digits: string): string => {
  if (digits.length <= 3) return digits
  const head = digits.slice(0, -3)
  const tail = digits.slice(-3)
  return `${head.replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${tail}`
}

// 15000000 paise -> "₹1,50,000.00"; negatives get a leading minus.
export const formatRupees = (paise: number): string => {
  const sign = paise < 0 ? "-" : ""
  const abs = Math.abs(paise)
  const rupees = Math.floor(abs / 100)
  const rest = abs % 100
  return `${sign}₹${groupIndian(String(rupees))}.${String(rest).padStart(2, "0")}`
}

// "3000", "3,000", "₹3,000.5" -> 300000, 300050. Undefined for anything
// else, such as an amount with more than two decimals.
export const parseRupees = (text: string): number | undefined => {
  const cleaned = text.replace(/[₹,\s]/g, "")
  const match = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(cleaned)
  if (match === null) return undefined
  const whole = Number(match[1])
  const fraction = Number((match[2] ?? "").padEnd(2, "0"))
  return whole * 100 + fraction
}

// Paise as a plain rupee amount for an input field: 300050 -> "3000.50".
export const rupeesInput = (paise: number): string =>
  paise % 100 === 0 ? String(paise / 100) : `${Math.floor(paise / 100)}.${String(paise % 100).padStart(2, "0")}`

// Whole rupees drop their paise: 15000000 -> "₹1,50,000"; 15000050 stays
// "₹1,50,000.50". For charts, where most amounts are round.
export const formatRupeesShort = (paise: number): string => formatRupees(paise).replace(/\.00$/, "")

// An axis tick in rupees, the Indian way: ₹500, ₹50K, ₹1.5L, ₹2Cr.
export const compactRupees = (paise: number): string => {
  const rupees = Math.abs(paise) / 100
  const sign = paise < 0 ? "-" : ""
  const short = (value: number, unit: string) => `${sign}₹${Number(value.toFixed(1))}${unit}`
  if (rupees >= 1_00_00_000) return short(rupees / 1_00_00_000, "Cr")
  if (rupees >= 1_00_000) return short(rupees / 1_00_000, "L")
  if (rupees >= 1_000) return short(rupees / 1_000, "K")
  return `${sign}₹${Math.round(rupees)}`
}

// Money out or in, with its sign, so colour is never the only cue:
// "−₹2,400.00", "+₹12,000.00".
export const signedRupees = (paise: number, direction: "in" | "out"): string =>
  `${direction === "out" ? "\u2212" : "+"}${formatRupees(Math.abs(paise))}`
