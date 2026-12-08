import {
  type AccountPath,
  type ChargeForm,
  type ContributionForm,
  type DonationForm,
  type Entry,
  type EntryForm,
  type EntryKind,
  type HandoverForm,
  type Holder,
  InvalidEntry,
  type MemberId,
  type MemberRef,
  NewEntry,
  type PaidBy,
  type Paise,
  type PaymentForm,
  Posting,
  type ReimbursementForm,
  type ReversalInput,
  Handle,
  OTHERS_HANDLE,
  type SettlementForm,
  type Share,
  type SpendForm,
  type SpendSplitForm,
  type SplitForm,
  Unbalanced,
} from "@egre/domain"
import { Result, Schema } from "effect"
import {
  bankAccount,
  custodyAccount,
  expenseAccount,
  handleOf,
  incomeContributions,
  incomeCostRecovery,
  incomeDonations,
  incomeSponsorship,
  incomeTickets,
  isValidAccountPath,
  memberAccount,
} from "./accounts.ts"
import { splitByWeights } from "./split.ts"

const isHandle = Schema.is(Handle)

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/**
 * Every structural problem with a list of postings, as sentences. Empty when
 * there is none. Does not check the sum.
 */
export const postingProblems = (postings: ReadonlyArray<Posting>): ReadonlyArray<string> => {
  const problems: Array<string> = []
  if (postings.length < 2) problems.push(`An entry needs at least 2 postings, not ${postings.length}`)
  // One handle names one member, and one member has one handle.
  const idOfHandle = new Map<string, MemberId>()
  const handleOfId = new Map<MemberId, string>()
  postings.forEach((p, i) => {
    const at = `Posting ${i + 1}`
    if (!Number.isSafeInteger(p.amount)) problems.push(`${at}: the amount ${p.amount} is not a whole number of paise`)
    else if (p.amount === 0) problems.push(`${at}: the amount is zero`)
    if (!isValidAccountPath(p.account)) {
      problems.push(`${at}: ${JSON.stringify(p.account)} is not a valid account`)
      return
    }
    const handle = handleOf(p.account)
    const personal = p.account.startsWith("Assets:Members:") || p.account.startsWith("Assets:Custody:")
    if (personal) {
      if (handle === OTHERS_HANDLE) {
        problems.push(`${at}: the handle "${OTHERS_HANDLE}" is reserved for participant views`)
      } else if (handle === undefined || !isHandle(handle)) {
        problems.push(`${at}: ${p.account} does not end in a member handle`)
      } else if (p.memberId === null) {
        problems.push(`${at}: ${p.account} belongs to a member, but the posting has no member`)
      } else {
        const knownId = idOfHandle.get(handle)
        const knownHandle = handleOfId.get(p.memberId)
        if (knownId !== undefined && knownId !== p.memberId) {
          problems.push(`${at}: the handle ${handle} names two different members`)
        } else if (knownHandle !== undefined && knownHandle !== handle) {
          problems.push(`${at}: one member appears with two handles, ${knownHandle} and ${handle}`)
        }
        idOfHandle.set(handle, p.memberId)
        handleOfId.set(p.memberId, handle)
      }
    } else if (p.memberId !== null) {
      problems.push(`${at}: ${p.account} is not a member's account, but the posting names a member`)
    }
  })
  return problems
}

/** The exact sum of the amounts, as a bigint, so that large amounts cannot overflow. */
export const sumOf = (postings: ReadonlyArray<{ readonly amount: Paise }>): bigint =>
  postings.reduce((s, p) => s + BigInt(p.amount), 0n)

/**
 * Checks an entry before it is posted:
 * - at least 2 postings;
 * - every amount a non-zero safe integer;
 * - every account a valid path, and member accounts carry their member;
 * - a reversal names the entry it reverses and a reason; no other kind names one;
 * - the postings sum to zero, else `Unbalanced`.
 *
 * Structural problems are all reported in one `InvalidEntry`, so a person
 * sees every problem at once (D54). The sum is checked only when the
 * structure is sound.
 */
export const validateEntry = (entry: NewEntry): Result.Result<NewEntry, InvalidEntry | Unbalanced> => {
  const problems = [...postingProblems(entry.postings)]
  if (entry.kind === "reversal") {
    if (entry.reversesId === null) problems.push("A reversal must name the entry it reverses")
    if (entry.reason === null) problems.push("A reversal must give a reason")
  } else if (entry.reversesId !== null) {
    problems.push(`A ${entry.kind} entry cannot reverse another entry`)
  }
  if (problems.length > 0) return Result.fail(new InvalidEntry({ message: problems.join("; ") }))
  const sum = sumOf(entry.postings)
  if (sum !== 0n) {
    const asNumber = Number(sum)
    if (!Number.isSafeInteger(asNumber)) {
      return Result.fail(new InvalidEntry({ message: "The postings are too large to add up" }))
    }
    return Result.fail(new Unbalanced({ sum: asNumber }))
  }
  return Result.succeed(entry)
}

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------

type Header = Pick<NewEntry, "date" | "payee" | "memo" | "source" | "sourceRef">

const posting = (account: AccountPath, amount: number, memberId: MemberId | null = null): Posting =>
  new Posting({ account, amount: amount as Paise, memberId })

const memberPosting = (member: MemberRef, amount: number): Posting =>
  posting(memberAccount(member.handle), amount, member.id)

const holderPosting = (holder: Holder | PaidBy, amount: number): Posting => {
  switch (holder._tag) {
    case "Custody":
      return posting(custodyAccount(holder.member.handle), amount, holder.member.id)
    case "Bank":
      return posting(bankAccount(holder.name), amount)
    case "Fronted":
      return memberPosting(holder.member, amount)
  }
}

const sameHolder = (a: Holder, b: Holder): boolean =>
  a._tag === "Custody" && b._tag === "Custody"
    ? a.member.handle === b.member.handle || a.member.id === b.member.id
    : a._tag === "Bank" && b._tag === "Bank"
    ? a.name === b.name
    : false

const invalid = (message: string): Result.Result<never, InvalidEntry> =>
  Result.fail(new InvalidEntry({ message }))

const duplicateMember = (members: ReadonlyArray<MemberRef>): MemberRef | undefined => {
  const handles = new Set<string>()
  const ids = new Set<string>()
  for (const m of members) {
    if (handles.has(m.handle) || ids.has(m.id)) return m
    handles.add(m.handle)
    ids.add(m.id)
  }
  return undefined
}

const holderMember = (holder: Holder | PaidBy): ReadonlyArray<MemberRef> =>
  holder._tag === "Bank" ? [] : [holder.member]

/** Every member a form names, in order. */
export const membersOf = (form: EntryForm): ReadonlyArray<MemberRef> => {
  switch (form._tag) {
    case "spend":
      return holderMember(form.paidBy)
    case "split":
      return form.among.map((s) => s.member)
    case "spend+split":
      return [...holderMember(form.paidBy), ...form.among.map((s) => s.member)]
    case "charge":
      return form.lines.map((l) => l.member)
    case "payment":
    case "contribution":
      return [form.member, ...holderMember(form.receivedBy)]
    case "donation":
      return holderMember(form.receivedBy)
    case "reimbursement":
      return [form.member, ...holderMember(form.paidFrom)]
    case "handover":
      return [...holderMember(form.from), ...holderMember(form.to)]
    case "settlement":
      return [form.from, form.to]
  }
}

/**
 * A problem with the members a form names, if any: one handle for two
 * members, or two handles for one member.
 * Checked on the whole form, so the answer does not depend on rounding.
 */
const memberProblem = (members: ReadonlyArray<MemberRef>): string | undefined => {
  const idOfHandle = new Map<string, string>()
  const handleOfId = new Map<string, string>()
  for (const m of members) {
    const id = idOfHandle.get(m.handle)
    const handle = handleOfId.get(m.id)
    if (id !== undefined && id !== m.id) return `The handle ${m.handle} names two different members`
    if (handle !== undefined && handle !== m.handle) return `One member appears as both ${handle} and ${m.handle}`
    idOfHandle.set(m.handle, m.id)
    handleOfId.set(m.id, m.handle)
  }
  return undefined
}

const checked = <F extends EntryForm>(build: (form: F) => Result.Result<NewEntry, InvalidEntry>) =>
(form: F): Result.Result<NewEntry, InvalidEntry> => {
  const problem = memberProblem(membersOf(form))
  return problem === undefined ? build(form) : invalid(problem)
}

/**
 * Makes the entry and checks it. A builder writes balanced postings by
 * construction, so `Unbalanced` here is a bug and is thrown as a defect.
 */
const finish = (
  header: Header,
  kind: EntryKind,
  postings: ReadonlyArray<Posting>,
  extra: Pick<NewEntry, "reversesId" | "reason"> = { reversesId: null, reason: null },
): Result.Result<NewEntry, InvalidEntry> => {
  const entry = new NewEntry({
    date: header.date,
    kind,
    payee: header.payee,
    memo: header.memo,
    postings,
    reversesId: extra.reversesId,
    reason: extra.reason,
    source: header.source,
    sourceRef: header.sourceRef,
  })
  const checked = validateEntry(entry)
  if (Result.isSuccess(checked)) return Result.succeed(checked.success)
  const error = checked.failure
  if (error._tag === "Unbalanced") throw new Error(`Bug: a ${kind} entry was built unbalanced (sum ${error.sum})`)
  return Result.fail(error)
}

/**
 * The split postings: Dr `Assets:Members:<each>` by weight, Cr
 * `Income:CostRecovery`. A member whose share rounds to 0 gets no posting.
 */
const splitPostings = (
  amount: Paise,
  among: ReadonlyArray<Share>,
): Result.Result<ReadonlyArray<Posting>, InvalidEntry> => {
  const dup = duplicateMember(among.map((s) => s.member))
  if (dup !== undefined) return invalid(`${dup.handle} is listed twice in the split`)
  if (among.every((s) => s.weight === 0)) return invalid("At least one person in a split needs a weight above 0")
  const shares = splitByWeights(amount, among.map((s) => s.weight))
  const postings: Array<Posting> = []
  among.forEach((s, i) => {
    const share = shares[i]!
    if (share !== 0) postings.push(memberPosting(s.member, share))
  })
  postings.push(posting(incomeCostRecovery, -amount))
  return Result.succeed(postings)
}

const spendPostings = (form: SpendForm | SpendSplitForm): ReadonlyArray<Posting> => [
  posting(expenseAccount(form.category, form.subcategory ?? undefined), form.amount),
  holderPosting(form.paidBy, -form.amount),
]

/** `spend`: Dr `Expenses:<category>[:<sub>]`, Cr the custody, bank or (fronted) member account that paid. */
export const spend = checked((form: SpendForm) => finish(form, "spend", spendPostings(form)))

/** `split`: Dr `Assets:Members:<each>` by weight, Cr `Income:CostRecovery`. */
export const split = checked((form: SplitForm) =>
  Result.flatMap(splitPostings(form.amount, form.among), (postings) => finish(form, "split", postings))
)

/** `spend+split`: the spend and the split of the same amount, in one entry. */
export const spendAndSplit = checked((form: SpendSplitForm) =>
  Result.flatMap(
    splitPostings(form.amount, form.among),
    (postings) => finish(form, "spend+split", [...spendPostings(form), ...postings]),
  )
)

/** `charge`: Dr `Assets:Members:<each>` with their amount, Cr `Income:Tickets` with the total. */
export const charge = checked((form: ChargeForm) => {
  const dup = duplicateMember(form.lines.map((l) => l.member))
  if (dup !== undefined) return invalid(`${dup.handle} is charged twice`)
  const total = form.lines.reduce((s, l) => s + l.amount, 0)
  if (!Number.isSafeInteger(total)) return invalid("The charges are too large to add up")
  return finish(form, "charge", [
    ...form.lines.map((l) => memberPosting(l.member, l.amount)),
    posting(incomeTickets, -total),
  ])
})

/** `payment`: a member pays what they owe. Dr the holder who received it, Cr `Assets:Members:<member>`. */
export const payment = checked((form: PaymentForm) =>
  finish(form, "payment", [holderPosting(form.receivedBy, form.amount), memberPosting(form.member, -form.amount)])
)

/**
 * `contribution`: a sliding-scale gift. It always posts through the member's
 * account, so their statement lists it: Dr `Assets:Members:<member>`, Cr
 * `Income:Contributions`; Dr the holder, Cr `Assets:Members:<member>`.
 */
export const contribution = checked((form: ContributionForm) =>
  finish(form, "contribution", [
    memberPosting(form.member, form.amount),
    posting(incomeContributions, -form.amount),
    holderPosting(form.receivedBy, form.amount),
    memberPosting(form.member, -form.amount),
  ])
)

/** `donation`: a gift from outside. Dr the holder, Cr `Income:Donations` or `Income:Sponsorship`. */
export const donation = checked((form: DonationForm) =>
  finish(form, "donation", [
    holderPosting(form.receivedBy, form.amount),
    posting(form.income === "Sponsorship" ? incomeSponsorship : incomeDonations, -form.amount),
  ])
)

/** `reimbursement`: the fund pays a member back. Dr `Assets:Members:<member>`, Cr the holder. */
export const reimbursement = checked((form: ReimbursementForm) =>
  finish(form, "reimbursement", [memberPosting(form.member, form.amount), holderPosting(form.paidFrom, -form.amount)])
)

/** `handover`: ledger money moves between holders. Dr the receiver, Cr the giver. */
export const handover = checked((form: HandoverForm) =>
  sameHolder(form.from, form.to)
    ? invalid("A handover needs two different holders")
    : finish(form, "handover", [holderPosting(form.to, form.amount), holderPosting(form.from, -form.amount)])
)

/** `settlement`: in a group, one member pays another directly. Dr `Assets:Members:<to>`, Cr `Assets:Members:<from>`. */
export const settlement = checked((form: SettlementForm) =>
  form.from.id === form.to.id
    ? invalid("A settlement needs two different members")
    : finish(form, "settlement", [memberPosting(form.to, form.amount), memberPosting(form.from, -form.amount)])
)

/** Builds the entry for any form, by its tag. */
export const buildEntry = (form: EntryForm): Result.Result<NewEntry, InvalidEntry> => {
  switch (form._tag) {
    case "spend":
      return spend(form)
    case "split":
      return split(form)
    case "spend+split":
      return spendAndSplit(form)
    case "charge":
      return charge(form)
    case "payment":
      return payment(form)
    case "contribution":
      return contribution(form)
    case "donation":
      return donation(form)
    case "reimbursement":
      return reimbursement(form)
    case "handover":
      return handover(form)
    case "settlement":
      return settlement(form)
  }
}

/**
 * A reversal (D3, D40): the same postings with opposite signs, linked to the
 * entry it reverses, with a reason. Payee and memo are kept, so the history
 * reads as one edit.
 */
export const reverse = (
  entry: Pick<Entry, "id" | "payee" | "memo" | "postings">,
  input: ReversalInput,
): Result.Result<NewEntry, InvalidEntry> =>
  input.reason.trim() === ""
    ? invalid("A reversal must give a reason")
    : finish(
      { date: input.date, payee: entry.payee, memo: entry.memo, source: input.source, sourceRef: input.sourceRef },
      "reversal",
      entry.postings.map((p) => posting(p.account, -p.amount, p.memberId)),
      { reversesId: entry.id, reason: input.reason },
    )
