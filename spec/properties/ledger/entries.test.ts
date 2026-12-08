// Entries: builders, validation, reversals and the canonical serialization
// (docs/testing.md, "Entries").

import { describe, expect, it } from "@effect/vitest"
import {
  AccountPath,
  type EntryForm,
  type Holder,
  InvalidEntry,
  type MemberRef,
  NewEntry,
  type PaidBy,
  type Paise,
  Posting,
  Unbalanced,
} from "@egre/domain"
import {
  accountBalances,
  buildEntry,
  canonicalEntry,
  decodeCanonicalEntry,
  membersOf,
  reverse,
  splitByWeights,
  validateEntry,
} from "@egre/ledger"
import { Arbitrary, Result, Schema } from "effect"
import { crowdedForm, entryId, rawForm, runs } from "./generators.ts"

const options = { arbitrary: { runs: runs(300) } }

// -- A second statement of the table in docs/accounting.md ------------------
// What each form must do to balances, written from the table, not from the
// builders.

const holderAccount = (h: Holder | PaidBy): string =>
  h._tag === "Bank"
    ? `Assets:Bank:${h.name}`
    : h._tag === "Custody"
    ? `Assets:Custody:${h.member.handle}`
    : `Assets:Members:${h.member.handle}`
const member = (m: MemberRef) => `Assets:Members:${m.handle}`

const expectedDeltas = (form: EntryForm): Map<string, number> => {
  const d = new Map<string, number>()
  const add = (account: string, amount: number) => d.set(account, (d.get(account) ?? 0) + amount)
  const splitAmong = (amount: number, among: ReadonlyArray<{ member: MemberRef; weight: number }>) => {
    const shares = splitByWeights(amount as Paise, among.map((s) => s.weight as 0))
    among.forEach((s, i) => add(member(s.member), shares[i]!))
    add("Income:CostRecovery", -amount)
  }
  switch (form._tag) {
    case "spend":
    case "spend+split":
      add(
        form.subcategory === null ? `Expenses:${form.category}` : `Expenses:${form.category}:${form.subcategory}`,
        form.amount,
      )
      add(holderAccount(form.paidBy), -form.amount)
      if (form._tag === "spend+split") splitAmong(form.amount, form.among)
      break
    case "split":
      splitAmong(form.amount, form.among)
      break
    case "charge":
      for (const l of form.lines) {
        add(member(l.member), l.amount)
        add("Income:Tickets", -l.amount)
      }
      break
    case "payment":
      add(holderAccount(form.receivedBy), form.amount)
      add(member(form.member), -form.amount)
      break
    case "contribution":
      add(holderAccount(form.receivedBy), form.amount)
      add("Income:Contributions", -form.amount)
      break
    case "donation":
      add(holderAccount(form.receivedBy), form.amount)
      add(`Income:${form.income}`, -form.amount)
      break
    case "reimbursement":
      add(member(form.member), form.amount)
      add(holderAccount(form.paidFrom), -form.amount)
      break
    case "handover":
      add(holderAccount(form.to), form.amount)
      add(holderAccount(form.from), -form.amount)
      break
    case "settlement":
      add(member(form.to), form.amount)
      add(member(form.from), -form.amount)
      break
  }
  for (const [k, v] of d) if (v === 0) d.delete(k)
  return d
}

/** Whether a form is one that must be refused, and why. */
const expectedProblem = (form: EntryForm): string | undefined => {
  const refs = membersOf(form)
  if (refs.some((m) => m.handle === "others")) return "reserved handle"
  for (const a of refs) {
    for (const b of refs) if ((a.handle === b.handle) !== (a.id === b.id)) return "inconsistent members"
  }
  const twice = (ms: ReadonlyArray<MemberRef>) => new Set(ms.map((m) => m.id)).size !== ms.length
  switch (form._tag) {
    case "split":
    case "spend+split":
      if (twice(form.among.map((s) => s.member))) return "listed twice"
      if (form.among.every((s) => s.weight === 0)) return "all weights zero"
      return undefined
    case "charge":
      return twice(form.lines.map((l) => l.member)) ? "charged twice" : undefined
    case "handover":
      return holderAccount(form.from) === holderAccount(form.to) ? "same holder" : undefined
    case "settlement":
      return form.from.id === form.to.id ? "same member" : undefined
    default:
      return undefined
  }
}

const sum = (ps: ReadonlyArray<{ amount: number }>) => ps.reduce((s, p) => s + BigInt(p.amount), 0n)
const isAccountPath = Schema.is(AccountPath)

describe("entry builders", () => {
  it.prop("every entry built from a form balances and is valid", [Arbitrary.schema(Schema.Boolean), rawForm, crowdedForm], ([crowded, raw, fitted]) => {
    const form = crowded ? fitted : raw
    const built = buildEntry(form)
    if (Result.isFailure(built)) {
      expect(built.failure).toBeInstanceOf(InvalidEntry)
      return
    }
    const entry = built.success
    expect(sum(entry.postings)).toBe(0n)
    expect(entry.postings.length).toBeGreaterThanOrEqual(2)
    for (const p of entry.postings) {
      expect(p.amount).not.toBe(0)
      expect(Number.isSafeInteger(p.amount)).toBe(true)
      expect(isAccountPath(p.account)).toBe(true)
    }
    expect(Result.isSuccess(validateEntry(entry))).toBe(true)
  }, options)

  it.prop("a form is refused exactly when its input is inconsistent", [Arbitrary.schema(Schema.Boolean), rawForm, crowdedForm], ([crowded, raw, fitted]) => {
    const form = crowded ? fitted : raw
    const problem = expectedProblem(form)
    const built = buildEntry(form)
    const outcome = Result.isFailure(built) ? `refused: ${built.failure.message}` : "built"
    if (problem === undefined) expect(outcome).toBe("built")
    else expect(outcome).toMatch(/^refused: /)
  }, options)

  it.prop(
    "each form moves the accounts that docs/accounting.md prescribes, by the right amounts",
    [rawForm],
    ([form]) => {
      const built = buildEntry(form)
      if (Result.isFailure(built)) return
      expect(new Map(accountBalances([built.success]))).toEqual(expectedDeltas(form))
    },
    options,
  )

  it.prop("the entry keeps the form's kind, date, payee, memo and source", [rawForm], ([form]) => {
    const built = buildEntry(form)
    if (Result.isFailure(built)) return
    const e = built.success
    expect([e.kind, e.date, e.payee, e.memo, e.source, e.sourceRef, e.reversesId, e.reason]).toEqual([
      form._tag,
      form.date,
      form.payee,
      form.memo,
      form.source,
      form.sourceRef,
      null,
      null,
    ])
  }, options)

  it.prop("postings on member and custody accounts carry their member", [rawForm], ([form]) => {
    const built = buildEntry(form)
    if (Result.isFailure(built)) return
    const ids = new Map<string, string>(membersOf(form).map((m) => [m.handle, m.id]))
    for (const p of built.success.postings) {
      const match = /^Assets:(Members|Custody):(.+)$/.exec(p.account)
      expect(p.memberId).toBe(match === null ? null : ids.get(match[2]!))
    }
  }, options)
})

// -- Validation ---------------------------------------------------------------

const plainAccount = Arbitrary.schema(AccountPath).pipe(
  Arbitrary.filter((a) => !a.startsWith("Assets:Members:") && !a.startsWith("Assets:Custody:")),
)
const nonZero = Arbitrary.schema(
  Schema.Union([
    Schema.Int.check(Schema.isBetween({ minimum: -1e12, maximum: -1 })),
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1e12 })),
  ]),
)
const postings = Arbitrary.array(
  Arbitrary.all({ account: plainAccount, amount: nonZero }).pipe(
    Arbitrary.map(({ account, amount }) => new Posting({ account, amount: amount as Paise, memberId: null })),
  ),
  { maxLength: 8 },
)
const anEntry = Arbitrary.schema(NewEntry)

const withPostings = (e: NewEntry, ps: ReadonlyArray<Posting>): NewEntry =>
  new NewEntry({ ...e, kind: "spend", reversesId: null, reason: null, postings: ps })

describe("validation", () => {
  it.prop(
    "postings that do not sum to zero are refused with Unbalanced, and those that do are accepted",
    { entry: anEntry, postings },
    ({ entry, postings }) => {
      if (postings.length < 2) return
      const result = validateEntry(withPostings(entry, postings))
      const s = sum(postings)
      if (s === 0n) expect(Result.isSuccess(result)).toBe(true)
      else expect(result).toEqual(Result.fail(new Unbalanced({ sum: Number(s) })))
    },
    options,
  )

  it.prop(
    "an entry balanced by one last posting is accepted",
    { entry: anEntry, postings, last: plainAccount },
    ({ entry, last, postings }) => {
      const s = sum(postings)
      if (postings.length === 0 || s === 0n) return
      const all = [...postings, new Posting({ account: last, amount: -Number(s) as Paise, memberId: null })]
      expect(Result.isSuccess(validateEntry(withPostings(entry, all)))).toBe(true)
    },
    options,
  )

  it.prop("fewer than two postings are refused", { entry: anEntry, postings }, ({ entry, postings }) => {
    const one = postings.slice(0, 1)
    const result = validateEntry(withPostings(entry, one))
    expect(Result.isFailure(result) && result.failure._tag).toBe("InvalidEntry")
  }, options)

  it.prop(
    "a zero-amount posting is refused, even when the entry balances",
    { entry: anEntry, a: plainAccount, b: plainAccount, c: plainAccount, amount: nonZero },
    ({ a, amount, b, c, entry }) => {
      const ps = [
        new Posting({ account: a, amount: amount as Paise, memberId: null }),
        new Posting({ account: b, amount: 0 as Paise, memberId: null }),
        new Posting({ account: c, amount: -amount as Paise, memberId: null }),
      ]
      const result = validateEntry(withPostings(entry, ps))
      expect(Result.isFailure(result) && result.failure._tag).toBe("InvalidEntry")
    },
    options,
  )

  it.prop(
    "an invalid account path is refused, even when the entry balances",
    {
      entry: anEntry,
      good: plainAccount,
      bad: Arbitrary.schema(Schema.String).pipe(Arbitrary.filter((s) => !Schema.is(AccountPath)(s))),
      amount: nonZero,
    },
    ({ amount, bad, entry, good }) => {
      // Built around the constructors, as a value from outside could be.
      const ps = [
        { account: good, amount, memberId: null },
        { account: bad, amount: -amount, memberId: null },
      ] as unknown as ReadonlyArray<Posting>
      const e = { ...withPostings(entry, []), postings: ps } as NewEntry
      const result = validateEntry(e)
      expect(Result.isFailure(result) && result.failure._tag).toBe("InvalidEntry")
    },
    options,
  )

  it.prop(
    "a member or custody posting without its member is refused",
    {
      entry: anEntry,
      handle: Arbitrary.schema(Schema.Literals(["asha", "dev"])),
      kind: Arbitrary.schema(Schema.Literals(["Members", "Custody"])),
      other: plainAccount,
      amount: nonZero,
    },
    ({ amount, entry, handle, kind, other }) => {
      const ps = [
        new Posting({ account: `Assets:${kind}:${handle}` as AccountPath, amount: amount as Paise, memberId: null }),
        new Posting({ account: other, amount: -amount as Paise, memberId: null }),
      ]
      const result = validateEntry(withPostings(entry, ps))
      expect(Result.isFailure(result) && result.failure._tag).toBe("InvalidEntry")
    },
    options,
  )

  it.prop("a reversal without a reason or a target is refused", [anEntry, postings], ([entry, postings]) => {
    if (postings.length < 2 || sum(postings) !== 0n) return
    const base = withPostings(entry, postings)
    const noTarget = new NewEntry({ ...base, kind: "reversal", reversesId: null, reason: "Typo" })
    const noReason = new NewEntry({ ...base, kind: "reversal", reversesId: entryId(1), reason: null })
    expect(Result.isFailure(validateEntry(noTarget))).toBe(true)
    expect(Result.isFailure(validateEntry(noReason))).toBe(true)
  }, options)
})

// -- Reversals ----------------------------------------------------------------

const reason = Arbitrary.schema(Schema.NonEmptyString).pipe(Arbitrary.filter((s) => s.trim() !== ""))

describe("reversals", () => {
  it.prop(
    "a reversal has the same postings with opposite signs, and names the entry and the reason",
    { form: rawForm, reason },
    ({ form, reason }) => {
      const built = buildEntry(form)
      if (Result.isFailure(built)) return
      const original = { ...built.success, id: entryId(1) }
      const rev = Result.getOrThrow(
        reverse(original, { date: form.date, reason, source: "manual", sourceRef: null }),
      )
      expect(rev.kind).toBe("reversal")
      expect(rev.reversesId).toBe(original.id)
      expect(rev.reason).toBe(reason)
      expect(rev.postings.map((p) => [p.account, -p.amount, p.memberId])).toEqual(
        original.postings.map((p) => [p.account, p.amount, p.memberId]),
      )
      expect(Result.isSuccess(validateEntry(rev))).toBe(true)
    },
    options,
  )

  it.prop("an entry plus its reversal changes no balance", { form: rawForm, reason }, ({ form, reason }) => {
    const built = buildEntry(form)
    if (Result.isFailure(built)) return
    const original = { ...built.success, id: entryId(1) }
    const rev = Result.getOrThrow(reverse(original, { date: form.date, reason, source: "manual", sourceRef: null }))
    expect(accountBalances([original, rev]).size).toBe(0)
  }, options)

  it.prop("reversing a reversal gives back the original postings", { form: rawForm, reason }, ({ form, reason }) => {
    const built = buildEntry(form)
    if (Result.isFailure(built)) return
    const input = { date: form.date, reason, source: "manual" as const, sourceRef: null }
    const once = Result.getOrThrow(reverse({ ...built.success, id: entryId(1) }, input))
    const twice = Result.getOrThrow(reverse({ ...once, id: entryId(2) }, input))
    expect(twice.postings).toEqual(built.success.postings)
  }, options)

  it.prop("a reversal with a blank reason is refused", { form: rawForm }, ({ form }) => {
    const built = buildEntry(form)
    if (Result.isFailure(built)) return
    const rev = reverse({ ...built.success, id: entryId(1) }, {
      date: form.date,
      reason: "   ",
      source: "manual",
      sourceRef: null,
    })
    expect(Result.isFailure(rev)).toBe(true)
  }, options)
})

// -- Canonical serialization --------------------------------------------------

const noNegativeZero = (value: unknown): unknown =>
  Object.is(value, -0)
    ? 0
    : Array.isArray(value)
    ? value.map(noNegativeZero)
    : value !== null && typeof value === "object"
    ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, noNegativeZero(v)]))
    : value

describe("canonical serialization", () => {
  it.prop("the canonical text of an entry decodes back to the same entry", [anEntry], ([entry]) => {
    const text = canonicalEntry(entry)
    const decoded = decodeCanonicalEntry(text)
    // JSON has no negative zero, so -0 comes back as 0: the same number.
    expect(noNegativeZero(Schema.encodeSync(NewEntry)(decoded))).toEqual(
      noNegativeZero(Schema.encodeSync(NewEntry)(entry)),
    )
    expect(canonicalEntry(decoded)).toBe(text)
  }, options)

  it.prop("the canonical text does not depend on the order of the fields", [anEntry], ([entry]) => {
    const shuffled = new NewEntry(
      Object.fromEntries(Object.entries({ ...entry }).reverse()) as unknown as ConstructorParameters<
        typeof NewEntry
      >[0],
    )
    expect(canonicalEntry(shuffled)).toBe(canonicalEntry(entry))
  }, options)
})
