import { CalendarDate, Category, EntrySource, MemberId, Paise, Slug } from "@egre/domain"
import { Schema } from "effect"
import { ShareWeight } from "./split.ts"

// The inputs of the entry forms (docs/accounting.md, "Entry kinds"). The app
// shows forms, not postings. Each form becomes one entry of one kind.
//
// These shapes are new. They live here until the commands need them, and
// then belong in packages/domain.

/** A positive amount in paise. */
export const Amount = Paise.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(1)))
export type Amount = typeof Amount.Type

/**
 * A member as the ledger core needs one: the id for the posting and the
 * handle for the account path. A domain Member has both fields.
 */
export const MemberRef = Schema.Struct({ id: MemberId, handle: Slug })
export type MemberRef = typeof MemberRef.Type

/** Where ledger money is held: in a person's hands or in a bank account. */
export const Holder = Schema.TaggedUnion({
  Custody: { member: MemberRef },
  Bank: { name: Slug },
})
export type Holder = typeof Holder.Type

/**
 * Who paid for a spend: a holder of ledger money, or a member who fronted the
 * money themselves.
 */
export const PaidBy = Schema.TaggedUnion({
  Custody: { member: MemberRef },
  Bank: { name: Slug },
  Fronted: { member: MemberRef },
})
export type PaidBy = typeof PaidBy.Type

/** One person in a split, with their weight. */
export const Share = Schema.Struct({ member: MemberRef, weight: ShareWeight })
export type Share = typeof Share.Type

/** One person in a charge, with what they are charged. */
export const ChargeLine = Schema.Struct({ member: MemberRef, amount: Amount })
export type ChargeLine = typeof ChargeLine.Type

/** Fields every form has. */
export const EntryHeader = {
  date: CalendarDate,
  payee: Schema.NonEmptyString,
  memo: Schema.String,
  source: EntrySource,
  sourceRef: Schema.NullOr(Schema.String),
} as const

const spendFields = {
  amount: Amount,
  category: Category,
  subcategory: Schema.NullOr(Category),
  paidBy: PaidBy,
} as const

const splitFields = {
  amount: Amount,
  among: Schema.NonEmptyArray(Share),
} as const

/**
 * Every form, tagged by the kind of entry it writes. A reversal is not a
 * form: it is made from the entry it reverses, with `reverse`.
 */
export const EntryForm = Schema.TaggedUnion({
  spend: { ...EntryHeader, ...spendFields },
  split: { ...EntryHeader, ...splitFields },
  "spend+split": { ...EntryHeader, ...spendFields, among: splitFields.among },
  charge: { ...EntryHeader, lines: Schema.NonEmptyArray(ChargeLine) },
  payment: { ...EntryHeader, member: MemberRef, amount: Amount, receivedBy: Holder },
  contribution: { ...EntryHeader, member: MemberRef, amount: Amount, receivedBy: Holder },
  donation: {
    ...EntryHeader,
    amount: Amount,
    receivedBy: Holder,
    income: Schema.Literals(["Donations", "Sponsorship"]),
  },
  reimbursement: { ...EntryHeader, member: MemberRef, amount: Amount, paidFrom: Holder },
  handover: { ...EntryHeader, from: Holder, to: Holder, amount: Amount },
})
export type EntryForm = typeof EntryForm.Type

export type SpendForm = typeof EntryForm.cases.spend.Type
export type SplitForm = typeof EntryForm.cases.split.Type
export type SpendSplitForm = (typeof EntryForm.cases)["spend+split"]["Type"]
export type ChargeForm = typeof EntryForm.cases.charge.Type
export type PaymentForm = typeof EntryForm.cases.payment.Type
export type ContributionForm = typeof EntryForm.cases.contribution.Type
export type DonationForm = typeof EntryForm.cases.donation.Type
export type ReimbursementForm = typeof EntryForm.cases.reimbursement.Type
export type HandoverForm = typeof EntryForm.cases.handover.Type

/** The input of `reverse`. A reversal must carry a reason (D40). */
export const ReversalInput = Schema.Struct({
  date: CalendarDate,
  reason: Schema.NonEmptyString,
  source: EntrySource,
  sourceRef: Schema.NullOr(Schema.String),
})
export type ReversalInput = typeof ReversalInput.Type
