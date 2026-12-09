// Abstract inputs for the model commands, and how they become real calls.
//
// fast-check draws every command before the run starts, so an input cannot
// hold the ids the run will make. It holds picks instead: "the 2nd space",
// "a member of another space", "an actor with a role here". The picks are
// resolved against the model state when the command runs, so the model and
// the real system get the same call.
import {
  Category,
  type EntryForm,
  type Holder,
  type MemberRef,
  type PaidBy,
  Paise,
  type ShareWeight,
} from "@egre/accounting"
import { type Actor, AgentActor, CalendarDate, Handle, Slug, SystemActor, UserActor, UserId } from "@egre/domain"
import fc from "fast-check"
import { rolesOf } from "../model/permissions.ts"
import { membersIn, type State } from "../model/state.ts"

// The people in every run. Each run starts with none of them in any space.
export const people = ["asha", "ravi", "meera", "dev", "zoe"].map((u) => UserId.make(u))

// Handles are plain lowercase words, so that Postgres and JavaScript sort them alike.
export const handles = ["asha", "ravi", "meera", "dev", "kiran", "neha"]

const weighted = <T>(...options: ReadonlyArray<readonly [number, fc.Arbitrary<T>]>) =>
  fc.oneof(...options.map(([weight, arbitrary]) => ({ weight, arbitrary })))

const pickFrom = <T>(list: ReadonlyArray<T>, n: number): T | undefined =>
  list.length === 0 ? undefined : list[n % list.length]

// ---------------------------------------------------------------------------
// Actors: a person who manages the space (its owner or an admin), a person
// with any role there, an agent acting for one, a person with no role
// there, or a system job.

export interface ActorPick {
  readonly kind: "manager" | "role" | "agent" | "stranger" | "system"
  readonly n: number
}
export const actorPick: fc.Arbitrary<ActorPick> = fc.record({
  kind: weighted<ActorPick["kind"]>(
    [7, fc.constant("manager")],
    [2, fc.constant("role")],
    [2, fc.constant("agent")],
    [2, fc.constant("stranger")],
    [2, fc.constant("system")],
  ),
  n: fc.nat(99),
})

export const resolveActor = (s: State, pick: ActorPick, spaceId: string | null): Actor => {
  const roles = (u: string) => (spaceId === null ? [] : rolesOf(s, u, spaceId))
  const managers = spaceId === null ? people : people.filter((u) => roles(u).includes("organizer"))
  const withRole = spaceId === null ? people : people.filter((u) => roles(u).length > 0)
  const without = spaceId === null ? people : people.filter((u) => roles(u).length === 0)
  const person = (...lists: ReadonlyArray<ReadonlyArray<UserId>>) =>
    pickFrom(lists.find((list) => list.length > 0) ?? people, pick.n)!
  switch (pick.kind) {
    case "manager":
      return new UserActor({ userId: person(managers, withRole) })
    case "role":
      return new UserActor({ userId: person(withRole) })
    case "agent":
      return new AgentActor({ agentId: "claude", onBehalfOf: person(withRole) })
    case "stranger":
      return new UserActor({ userId: person(without) })
    case "system":
      return new SystemActor({ job: "model" })
  }
}

// ---------------------------------------------------------------------------
// Spaces, ledgers, members, entries and invites: one that exists, or one that
// does not.

export type Pick = { readonly _tag: "known"; readonly n: number } | { readonly _tag: "unknown"; readonly id: string }
const pick: fc.Arbitrary<Pick> = weighted<Pick>(
  [14, fc.nat(99).map((n) => ({ _tag: "known", n }))],
  [1, fc.uuid().map((id) => ({ _tag: "unknown", id }))],
)
const resolvePick = (list: ReadonlyArray<{ readonly id: string }>, pick: Pick): string =>
  pick._tag === "unknown" ? pick.id : pickFrom(list, pick.n)?.id ?? "00000000-0000-0000-0000-000000000000"

export type SpacePick = Pick
export const spacePick = pick
export const resolveSpace = (s: State, pick: SpacePick): string => resolvePick(s.spaces, pick)

export type LedgerPick = Pick
export const ledgerPick = pick
export const resolveLedger = (s: State, pick: LedgerPick): string => resolvePick(s.ledgers, pick)

// A member of this space; of another space; or of this space under a handle
// that is not theirs.
export interface MemberPick {
  readonly from: "here" | "elsewhere" | "renamed"
  readonly n: number
  readonly ghost: string
}
export const memberPick: fc.Arbitrary<MemberPick> = fc.record({
  from: weighted<MemberPick["from"]>([12, fc.constant("here")], [1, fc.constant("elsewhere")], [1, fc.constant("renamed")]),
  n: fc.nat(99),
  ghost: fc.uuid(),
})
export const resolveMember = (s: State, spaceId: string | undefined, pick: MemberPick): MemberRef => {
  const here = membersIn(s, spaceId)
  const elsewhere = s.members.filter((m) => m.spaceId !== spaceId)
  const member = pick.from === "elsewhere"
    ? pickFrom(elsewhere, pick.n) ?? pickFrom(here, pick.n)
    : pickFrom(here, pick.n) ?? pickFrom(elsewhere, pick.n)
  if (member === undefined) return { id: pick.ghost as MemberRef["id"], handle: Handle.make("ghost") }
  const handle = pick.from === "renamed" ? `${member.handle}-x` : member.handle
  return { id: member.id as MemberRef["id"], handle: Handle.make(handle) }
}

export type Existing = { readonly _tag: "known"; readonly n: number } | { readonly _tag: "unknown"; readonly id: string }
export const existing = (known: number): fc.Arbitrary<Existing> =>
  weighted<Existing>(
    [known, fc.nat(99).map((n) => ({ _tag: "known", n }))],
    [1, fc.uuid().map((id) => ({ _tag: "unknown", id }))],
  )

// ---------------------------------------------------------------------------
// Entry forms

interface HolderPick {
  readonly kind: "Bank" | "Custody" | "Fronted"
  readonly ref: number
  readonly bank: string
}
const holderPick: fc.Arbitrary<HolderPick> = fc.record({
  kind: fc.constantFrom("Bank", "Custody", "Fronted"),
  ref: fc.nat(3),
  bank: fc.constantFrom("hdfc", "sbi"),
})

export interface FormPick {
  readonly kind: EntryForm["_tag"]
  readonly date: string
  readonly payee: string
  readonly amount: number
  readonly category: string
  readonly subcategory: string | null
  readonly income: "Donations" | "Sponsorship"
  readonly refs: ReadonlyArray<MemberPick>
  readonly count: number
  readonly weights: ReadonlyArray<number>
  readonly holders: ReadonlyArray<HolderPick>
}
export const formPick: fc.Arbitrary<FormPick> = fc.record({
  kind: fc.constantFrom<EntryForm["_tag"]>(
    "spend",
    "split",
    "spend+split",
    "charge",
    "payment",
    "contribution",
    "donation",
    "reimbursement",
    "handover",
    "settlement",
  ),
  date: fc.constantFrom("2026-01-10", "2026-01-12"),
  payee: fc.constantFrom("Homestay", "Bus"),
  amount: weighted([3, fc.integer({ min: 1, max: 20_000 })], [1, fc.integer({ min: 1, max: 5 })]),
  category: fc.constantFrom("Food", "Travel"),
  subcategory: fc.constantFrom(null, "Snacks"),
  income: fc.constantFrom("Donations" as const, "Sponsorship" as const),
  refs: fc.array(memberPick, { minLength: 4, maxLength: 4 }),
  count: fc.integer({ min: 1, max: 3 }),
  weights: fc.array(fc.integer({ min: 0, max: 3 }), { minLength: 4, maxLength: 4 }),
  holders: fc.array(holderPick, { minLength: 2, maxLength: 2 }),
})

export const resolveForm = (s: State, spaceId: string | undefined, pick: FormPick): EntryForm => {
  const ref = (i: number) => resolveMember(s, spaceId, pick.refs[i]!)
  const refs = pick.refs.slice(0, pick.count).map((_, i) => ref(i))
  const paidBy = (h: HolderPick): PaidBy =>
    h.kind === "Bank" ? { _tag: "Bank", name: Slug.make(h.bank) } : { _tag: h.kind, member: ref(h.ref) }
  const holder = (h: HolderPick): Holder =>
    h.kind === "Bank" ? { _tag: "Bank", name: Slug.make(h.bank) } : { _tag: "Custody", member: ref(h.ref) }
  const amount = Paise.make(pick.amount) as never
  const header = {
    date: CalendarDate.make(pick.date),
    payee: pick.payee,
    memo: "",
    source: "manual",
    sourceRef: null,
  } as const
  const spend = {
    amount,
    category: Category.make(pick.category),
    subcategory: pick.subcategory === null ? null : Category.make(pick.subcategory),
    paidBy: paidBy(pick.holders[0]!),
  }
  const among = refs.map((member, i) => ({ member, weight: pick.weights[i]! as ShareWeight }))
  const [h0, h1] = [holder(pick.holders[0]!), holder(pick.holders[1]!)]
  switch (pick.kind) {
    case "spend":
      return { _tag: "spend", ...header, ...spend }
    case "split":
      return { _tag: "split", ...header, amount, among: among as never }
    case "spend+split":
      return { _tag: "spend+split", ...header, ...spend, among: among as never }
    case "charge":
      return {
        _tag: "charge",
        ...header,
        lines: refs.map((member, i) => ({ member, amount: Paise.make(pick.amount + i) as never })) as never,
      }
    case "payment":
    case "contribution":
      return { _tag: pick.kind, ...header, member: ref(0), amount, receivedBy: h0 }
    case "donation":
      return { _tag: "donation", ...header, amount, receivedBy: h0, income: pick.income }
    case "reimbursement":
      return { _tag: "reimbursement", ...header, member: ref(0), amount, paidFrom: h0 }
    case "handover":
      return { _tag: "handover", ...header, from: h0, to: h1, amount }
    case "settlement":
      return { _tag: "settlement", ...header, from: ref(0), to: ref(1), amount }
  }
}
