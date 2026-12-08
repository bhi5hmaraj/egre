// Reviewing drafts (D9, D39): a person accepts a draft as it is, edits it and
// then accepts it, or discards it. Accepting posts through the same path as
// entry.record, so the same checks apply; an agent may never accept, since
// draft.accept is a post command.
import { check, CurrentCommand } from "@egre/commands"
import { Members } from "@egre/db"
import { Conflict, NotFound, StaleVersion } from "@egre/domain"
import { Effect } from "effect"
import { AccountingObj } from "../authz.ts"
import { defineAccountingCommand } from "../contract.ts"
import { Drafts } from "../Drafts.ts"
import { InvalidEntry, PeriodClosed, Unbalanced } from "../errors.ts"
import { formOfDraft } from "../importing.ts"
import { Ledgers } from "../Ledgers.ts"
import { postForm } from "./entries.ts"
import { type In, onLedger, shapeOf } from "./shared.ts"

// Who reviews drafts: the organizers and treasurers (accounting.fga).
const reviewers = check("can_approve_expense", (input: { readonly ledgerId: In<"draft.list">["ledgerId"] }) =>
  AccountingObj.ledger(input.ledgerId))

export const draftList = defineAccountingCommand({
  ...shapeOf("draft.list"),
  doc: "The drafts of an event's books, or of one import, in the order they were made, each with its status, its fields and the extractor's confidence.",
  errors: [],
  scopeOf: onLedger,
  permission: reviewers,
  run: Effect.fn("draft.list")(function* (input: In<"draft.list">) {
    return yield* (yield* Drafts).list(input.ledgerId, input.importId)
  }),
})

export const draftEdit = defineAccountingCommand({
  ...shapeOf("draft.edit"),
  doc: "Change a pending draft's fields before accepting it: date, description, amount, direction, category, payer, who shares it, or who received it. Give the version you read; StaleVersion if someone changed it since, Conflict if it is decided.",
  errors: [NotFound, Conflict, StaleVersion],
  scopeOf: onLedger,
  permission: reviewers,
  run: Effect.fn("draft.edit")(function* (input: In<"draft.edit">) {
    const drafts = yield* Drafts
    const draft = yield* drafts.lockPending(input.ledgerId, input.draftId)
    return yield* drafts.edit(input.ledgerId, input.draftId, input.version, {
      fields: input.fields,
      counterparty: draft.counterparty,
      confidence: draft.confidence,
    })
  }),
})

export const draftAccept = defineAccountingCommand({
  ...shapeOf("draft.accept"),
  doc: "Post a pending draft to the books, as entry.record posts a form: money out as a spend split equally among the chosen members, money in as a payment. Only a person may accept (D39). Conflict if it is decided already, so a draft posts at most one entry. InvalidEntry if a field the entry needs is empty.",
  errors: [NotFound, Conflict, InvalidEntry, Unbalanced, PeriodClosed],
  scopeOf: onLedger,
  permission: reviewers,
  run: Effect.fn("draft.accept")(function* (input: In<"draft.accept">) {
    const drafts = yield* Drafts
    const current = yield* CurrentCommand
    // Locked until commit: a second accept waits, then finds it approved.
    const draft = yield* drafts.lockPending(input.ledgerId, input.draftId)
    const ledger = yield* (yield* Ledgers).get(input.ledgerId)
    const form = formOfDraft(draft, yield* (yield* Members).list(ledger.spaceId))
    if (typeof form === "string") return yield* new InvalidEntry({ message: form })
    const entry = yield* postForm(input.ledgerId, form)
    const decided = yield* drafts.decide(input.ledgerId, input.draftId, {
      status: "approved",
      by: current.actor,
      entryId: entry.id,
    })
    return { draft: decided, entry }
  }),
})

export const draftDiscard = defineAccountingCommand({
  ...shapeOf("draft.discard"),
  doc: "Discard a pending draft: it is kept, marked rejected, and never posted. Conflict if it is decided already.",
  errors: [NotFound, Conflict],
  scopeOf: onLedger,
  permission: reviewers,
  run: Effect.fn("draft.discard")(function* (input: In<"draft.discard">) {
    const current = yield* CurrentCommand
    return yield* (yield* Drafts).decide(input.ledgerId, input.draftId, {
      status: "rejected",
      by: current.actor,
      entryId: null,
    })
  }),
})
