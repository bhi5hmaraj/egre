import { check, CurrentCommand, Outbox } from "@egre/commands"
import { Members } from "@egre/db"
import { Conflict, type LedgerId, type MemberId, NotFound, type UserId } from "@egre/domain"
import { Effect, Option } from "effect"
import { AccountingObj, AccountingTuples } from "../authz.ts"
import { Books } from "../Books.ts"
import { BooksReader, defineAccountingCommand } from "../contract.ts"
import { InvalidEntry, PeriodClosed, Unbalanced } from "../errors.ts"
import type { EntryForm } from "../forms.ts"
import { Ledgers } from "../Ledgers.ts"
import { buildEntry, incomeDonations, incomeSponsorship, membersOf } from "../ledger/index.ts"
import { type Entry, type Posting, ReversalInput } from "../records.ts"
import { type In, onLedger, shapeOf } from "./shared.ts"

// The members with a posting on the entry: its parties (D47).
const partiesOf = (postings: ReadonlyArray<Posting>): ReadonlyArray<MemberId> => [
  ...new Set(postings.flatMap((p) => (p.memberId === null ? [] : [p.memberId]))),
]

// An entry spends ledger money or brings money in from outside when it
// touches an expense or an outside income account. Expense viewers see those
// entries; entries between the ledger and one member stay private to that
// member and the admins (D6, D16). A reversal touches the same accounts as
// the entry it reverses, so it is seen by the same people.
const isSpending = (postings: ReadonlyArray<Posting>): boolean =>
  postings.some((p) => p.account.startsWith("Expenses:") || p.account === incomeDonations || p.account === incomeSponsorship)

// The members of the ledger's space (D74). None when there is no such
// ledger: appending to it then fails with NotFound.
const spaceMembers = (ledgerId: LedgerId) =>
  Effect.gen(function* () {
    const ledger = yield* (yield* Ledgers).get(ledgerId).pipe(Effect.option)
    return Option.isNone(ledger) ? [] : yield* (yield* Members).list(ledger.value.spaceId)
  })

// D51: the person posting has their own member among the parties.
const selfApproved = (ledgerId: LedgerId, userId: UserId | null, postings: ReadonlyArray<Posting>) =>
  Effect.gen(function* () {
    if (userId === null) return false
    const own = (yield* spaceMembers(ledgerId)).find((m) => m.userId === userId)
    return own !== undefined && postings.some((p) => p.memberId === own.id)
  })

// What every posted entry does besides the insert: flag self-approval on the
// command and queue the entry's permission tuples.
const afterPosting = (entry: Entry, flagged: boolean) =>
  Effect.gen(function* () {
    const current = yield* CurrentCommand
    const outbox = yield* Outbox
    if (flagged) yield* current.flagSelfApproved
    yield* outbox.enqueue({
      writes: AccountingTuples.entry({
        id: entry.id,
        ledgerId: entry.ledgerId,
        spending: isSpending(entry.postings),
        parties: partiesOf(entry.postings),
        submitter: current.userId ?? undefined,
      }),
    })
  })

// Every member the form names must be a member of this ledger's space, under
// the handle it gives: the handle becomes the account, the id the posting's
// member.
const checkMembers = (ledgerId: LedgerId, form: EntryForm) =>
  Effect.gen(function* () {
    const handleOf = new Map((yield* spaceMembers(ledgerId)).map((m) => [m.id, m.handle]))
    for (const ref of membersOf(form)) {
      if (handleOf.get(ref.id) !== ref.handle) {
        return yield* new InvalidEntry({ message: `${ref.handle} is not a member of this ledger` })
      }
    }
  })

// Posts a form to the ledger: its members checked, the ledger core's
// postings (D61), self-approval flagged (D51) and the entry's permission
// tuples queued. entry.record and draft.accept post through this one path.
export const postForm = Effect.fnUntraced(function* (ledgerId: LedgerId, form: EntryForm) {
  const books = yield* Books
  const current = yield* CurrentCommand
  yield* checkMembers(ledgerId, form)
  const newEntry = yield* Effect.fromResult(buildEntry(form))
  const flagged = yield* selfApproved(ledgerId, current.userId, newEntry.postings)
  const entry = yield* books.append(ledgerId, newEntry, { selfApproved: flagged })
  yield* afterPosting(entry, flagged)
  return entry
})

export const entryRecord = defineAccountingCommand({
  ...shapeOf("entry.record"),
  doc: "Post money to an event's books from a form: a spend, a split, a charge, a payment and so on. The ledger core writes the postings (D61). Flagged as self-approved when the person posting is a party (D51).",
  errors: [InvalidEntry, Unbalanced, NotFound, PeriodClosed, Conflict],
  scopeOf: onLedger,
  permission: check("can_record_money", (input: In<"entry.record">) => AccountingObj.ledger(input.ledgerId)),
  run: Effect.fn("entry.record")(function* (input: In<"entry.record">) {
    return yield* postForm(input.ledgerId, input.form)
  }),
})

export const entryReverse = defineAccountingCommand({
  ...shapeOf("entry.reverse"),
  doc: "Post the negation of an entry, with a reason (D3, D40). It keeps the entry's date, so the books of a past event stay in its period. Record the corrected entry with entry.record.",
  errors: [NotFound, PeriodClosed, Conflict, InvalidEntry],
  scopeOf: onLedger,
  // The model's own rule for reversing (accounting.fga). An entry that does
  // not exist is Forbidden, so its existence does not leak.
  permission: check("can_reverse", (input: In<"entry.reverse">) => AccountingObj.entry(input.entryId)),
  run: Effect.fn("entry.reverse")(function* (input: In<"entry.reverse">) {
    const books = yield* Books
    const current = yield* CurrentCommand
    const original = yield* books.get(input.ledgerId, input.entryId)
    const flagged = yield* selfApproved(input.ledgerId, current.userId, original.postings)
    const entry = yield* books.reverse(
      input.ledgerId,
      input.entryId,
      new ReversalInput({ date: original.date, reason: input.reason, source: "manual", sourceRef: null }),
      { selfApproved: flagged },
    )
    yield* afterPosting(entry, flagged)
    return entry
  }),
})

export const entryList = defineAccountingCommand({
  ...shapeOf("entry.list"),
  doc: "The entries of an event with all their postings, in number order. These are the full books, so only those who may export them may list them.",
  errors: [],
  scopeOf: onLedger,
  permission: check("can_export_full", (input: In<"entry.list">) => AccountingObj.ledger(input.ledgerId)),
  run: Effect.fn("entry.list")(function* (input: In<"entry.list">) {
    const books = yield* BooksReader
    return yield* books.list(input.ledgerId, {
      ...(input.afterSeq === undefined ? {} : { afterSeq: input.afterSeq }),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
    })
  }),
})
