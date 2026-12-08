// Generators for the ledger-core properties. Inputs come from the D59
// schemas through effect/Arbitrary, then are bent towards realistic ledgers:
// a small roster of members, a few banks and categories, valid dates.

import {
  buildEntry,
  Category,
  EntryForm,
  type ExportEntry,
  type Holder,
  MemberRef,
  type PaidBy,
  type Paise,
  reverse,
  type ShareWeight,
} from "@egre/accounting"
import { type CalendarDate, type EntryId, Slug } from "@egre/domain"
import { Arbitrary, Result, Schema } from "effect"

/** Runs for each property: more at night (EGRE_NIGHTLY=1). */
export const runs = (normal: number): number => (process.env.EGRE_NIGHTLY === "1" ? normal * 10 : normal)

const intBetween = (minimum: number, maximum: number) =>
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })))

/** Any total, from tiny to about ₹10 trillion, of either sign, including 0. */
export const total: Arbitrary.Arbitrary<Paise> = Arbitrary.schema(
  Schema.Union([
    Schema.Int.check(Schema.isBetween({ minimum: -1000, maximum: 1000 })),
    Schema.Int.check(Schema.isBetween({ minimum: -1e15, maximum: 1e15 })),
  ]),
).pipe(Arbitrary.map((n) => n as Paise))

/** One split weight: often 0 or small, sometimes very large. */
export const shareWeight: Arbitrary.Arbitrary<ShareWeight> = Arbitrary.schema(
  Schema.Union([
    Schema.Literal(0),
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 })),
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1e9 })),
  ]),
).pipe(Arbitrary.map((n) => n as ShareWeight))

/** Weights for a split: 1 to 15 of them, at least one above 0. */
export const weights: Arbitrary.Arbitrary<ReadonlyArray<ShareWeight>> = Arbitrary.array(shareWeight, {
  minLength: 1,
  maxLength: 15,
}).pipe(Arbitrary.filter((ws) => ws.some((w) => w > 0)))

/** A calendar date from 2020 to 2030, so that ledgers look real. */
export const date: Arbitrary.Arbitrary<CalendarDate> = Arbitrary.all([
  intBetween(2020, 2030),
  intBetween(1, 12),
  intBetween(1, 28),
]).pipe(
  Arbitrary.map(([y, m, d]) =>
    `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` as CalendarDate
  ),
)

/** 2 to 6 members with distinct ids and handles, none called "others". */
export const roster: Arbitrary.Arbitrary<ReadonlyArray<MemberRef>> = Arbitrary.array(Arbitrary.schema(MemberRef), {
  minLength: 2,
  maxLength: 6,
}).pipe(
  Arbitrary.map((members) => {
    const handles = new Set<string>()
    const ids = new Set<string>()
    return members.filter((m) => {
      if (m.handle === "others" || handles.has(m.handle) || ids.has(m.id)) return false
      handles.add(m.handle)
      ids.add(m.id)
      return true
    })
  }),
  Arbitrary.filter((members) => members.length >= 2),
)

/** Any form, straight from the schema. Members, dates and names are random. */
export const rawForm: Arbitrary.Arbitrary<EntryForm> = Arbitrary.schema(EntryForm)

const hash = (text: string): number => {
  let h = 7
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0
  return h
}

const BANKS = ["main", "petty"].map((b) => Slug.make(b))
const CATEGORIES = ["Accommodation", "Food", "Travel"].map((c) => Category.make(c))

/**
 * A form rewritten to use the roster's members, two banks and three
 * categories, and a valid date. Each random member maps to a roster member by
 * a hash, so shrinking still works. A member listed twice in a split or a
 * charge is kept once.
 */
export const fitForm = (
  form: EntryForm,
  members: ReadonlyArray<MemberRef>,
  on: CalendarDate,
  options: { readonly dedupe: boolean } = { dedupe: true },
): EntryForm => {
  const member = (m: MemberRef): MemberRef => members[hash(m.id) % members.length]!
  const holder = <H extends Holder | PaidBy>(h: H): H =>
    (h._tag === "Bank"
      ? { ...h, name: BANKS[hash(h.name) % BANKS.length]! }
      : { ...h, member: member(h.member) }) as H
  const once = <T extends { readonly member: MemberRef }>(items: ReadonlyArray<T>): [T, ...Array<T>] => {
    const seen = new Set<string>()
    const out = items.map((i) => ({ ...i, member: member(i.member) })).filter((i) => {
      if (!options.dedupe) return true
      if (seen.has(i.member.id)) return false
      seen.add(i.member.id)
      return true
    })
    return out as [T, ...Array<T>]
  }
  const category = (c: Category): Category => CATEGORIES[hash(c) % CATEGORIES.length]!
  const base = { ...form, date: on }
  switch (base._tag) {
    case "spend":
      return { ...base, category: category(base.category), subcategory: null, paidBy: holder(base.paidBy) }
    case "split":
      return { ...base, among: once(base.among) }
    case "spend+split":
      return {
        ...base,
        category: category(base.category),
        subcategory: null,
        paidBy: holder(base.paidBy),
        among: once(base.among),
      }
    case "charge":
      return { ...base, lines: once(base.lines) }
    case "payment":
    case "contribution":
      return { ...base, member: member(base.member), receivedBy: holder(base.receivedBy) }
    case "donation":
      return { ...base, receivedBy: holder(base.receivedBy) }
    case "reimbursement":
      return { ...base, member: member(base.member), paidFrom: holder(base.paidFrom) }
    case "handover":
      return { ...base, from: holder(base.from), to: holder(base.to) }
    case "settlement":
      return { ...base, from: member(base.from), to: member(base.to) }
  }
}

/** A fixed, valid UUID for entry number `seq`. */
export const entryId = (seq: number): EntryId =>
  `00000000-0000-7000-8000-${seq.toString(16).padStart(12, "0")}` as EntryId

/** A generated ledger: its members and its numbered entries. */
export interface GeneratedLedger {
  readonly members: ReadonlyArray<MemberRef>
  readonly entries: ReadonlyArray<ExportEntry>
}

/**
 * Numbers the forms that build, then appends reversals of some of the
 * entries (a reversal may itself be reversed).
 */
const numberEntries = (
  members: ReadonlyArray<MemberRef>,
  forms: ReadonlyArray<EntryForm>,
  dates: ReadonlyArray<CalendarDate>,
  reversals: ReadonlyArray<number>,
): GeneratedLedger => {
  const entries: Array<ExportEntry> = []
  forms.forEach((form, i) => {
    const built = buildEntry(fitForm(form, members, dates[i % dates.length]!))
    if (Result.isSuccess(built)) {
      const seq = entries.length + 1
      entries.push({ ...built.success, id: entryId(seq), seq: seq as ExportEntry["seq"] })
    }
  })
  for (const pick of reversals) {
    if (entries.length === 0) break
    const target = entries[pick % entries.length]!
    const built = reverse(target, {
      date: target.date,
      reason: "Generated correction",
      source: "manual",
      sourceRef: null,
    })
    if (Result.isSuccess(built)) {
      const seq = entries.length + 1
      entries.push({ ...built.success, id: entryId(seq), seq: seq as ExportEntry["seq"] })
    }
  }
  return { members, entries }
}

/** A ledger of up to `maxEntries` entries from every kind of form, with some reversals. */
export const ledger = (maxEntries = 25): Arbitrary.Arbitrary<GeneratedLedger> =>
  Arbitrary.all({
    members: roster,
    forms: Arbitrary.array(rawForm, { maxLength: maxEntries }),
    dates: Arbitrary.array(date, { minLength: 1, maxLength: 5 }),
    reversals: Arbitrary.array(intBetween(0, 1000), { maxLength: 4 }),
  }).pipe(Arbitrary.map(({ dates, forms, members, reversals }) => numberEntries(members, forms, dates, reversals)))

/**
 * A Splitwise-style group: only fronted spends split among members, and
 * settlements between members, so member balances sum to zero.
 */
export const groupLedger: Arbitrary.Arbitrary<GeneratedLedger> = Arbitrary.all({
  members: roster,
  forms: Arbitrary.array(
    Arbitrary.schema(Schema.Union([EntryForm.cases["spend+split"], EntryForm.cases.settlement])),
    { maxLength: 20 },
  ),
  dates: Arbitrary.array(date, { minLength: 1, maxLength: 3 }),
}).pipe(
  Arbitrary.map(({ dates, forms, members }) =>
    numberEntries(
      members,
      forms.map((f) =>
        f._tag === "settlement" ? f : {
          ...f,
          paidBy: { _tag: "Fronted" as const, member: f.paidBy._tag === "Bank" ? f.among[0].member : f.paidBy.member },
        }
      ),
      dates,
      [],
    )
  ),
)

/**
 * A form crowded onto two members and two banks, without removing
 * duplicates, so that refused forms are common.
 */
export const crowdedForm: Arbitrary.Arbitrary<EntryForm> = Arbitrary.all({ form: rawForm, members: roster, on: date })
  .pipe(Arbitrary.map(({ form, members, on }) => fitForm(form, members.slice(0, 2), on, { dedupe: false })))

/** Balances by key: any keys, any amounts. */
export const memberBalanceList: Arbitrary.Arbitrary<ReadonlyArray<Paise>> = Arbitrary.array(
  intBetween(-1e9, 1e9),
  { maxLength: 12 },
).pipe(Arbitrary.map((xs) => xs.map((x) => x as Paise)))
