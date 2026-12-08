import { firstRow } from "@egre/db"
import { Actor, Conflict, DraftId, type EntryId, Ids, type LedgerId, NotFound, StaleVersion } from "@egre/domain"
import { Context, Effect, Layer, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { Draft, DraftPayload, type DraftStatus } from "./importing.ts"
import { BankImportId } from "./values.ts"

export interface NewDraft {
  readonly ledgerId: LedgerId
  // The import and the row's place in its file, for a draft made from one.
  readonly from: { readonly importId: BankImportId; readonly position: number } | null
  readonly submittedBy: Actor
  readonly payload: DraftPayload
}

// Money waiting for a person in accounting.drafts (D9, D39): never part of a
// balance. Writes run inside a command, and every change writes a row
// change (D40).
export class Drafts extends Context.Service<Drafts, {
  readonly create: (input: NewDraft) => Effect.Effect<Draft>
  // The ledger's drafts, or one import's, in the order they were made.
  readonly list: (ledgerId: LedgerId, importId?: BankImportId) => Effect.Effect<ReadonlyArray<Draft>>
  // A pending draft, locked until the transaction ends, so that two people
  // deciding it at once take turns: the second sees it decided. NotFound:
  // not in this ledger. Conflict: it is not pending.
  readonly lockPending: (ledgerId: LedgerId, id: DraftId) => Effect.Effect<Draft, NotFound | Conflict>
  // Replaces the payload of a pending draft at this version. StaleVersion:
  // someone changed it since.
  readonly edit: (
    ledgerId: LedgerId,
    id: DraftId,
    version: number,
    payload: DraftPayload,
  ) => Effect.Effect<Draft, NotFound | Conflict | StaleVersion>
  // Decides a pending draft: approved, with the entry it posted, or rejected.
  readonly decide: (
    ledgerId: LedgerId,
    id: DraftId,
    decision: { readonly status: Extract<DraftStatus, "approved" | "rejected">; readonly by: Actor; readonly entryId: EntryId | null },
  ) => Effect.Effect<Draft, NotFound | Conflict>
}>()("egre/accounting/Drafts") {
  static readonly layer = Layer.effect(
    Drafts,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const ids = yield* Ids

      const columns = sql.literal("id, ledger_id, import_id, status, version, payload, entry_id")
      const Row = Schema.Struct({
        id: DraftId,
        ledgerId: Draft.fields.ledgerId,
        importId: Schema.NullOr(BankImportId),
        status: Draft.fields.status,
        version: Schema.Int,
        payload: DraftPayload,
        entryId: Draft.fields.entryId,
      })
      const toDraft = (row: typeof Row.Type) =>
        new Draft({
          id: row.id,
          ledgerId: row.ledgerId,
          importId: row.importId,
          status: row.status,
          version: row.version,
          fields: row.payload.fields,
          counterparty: row.payload.counterparty,
          confidence: row.payload.confidence,
          entryId: row.entryId,
        })
      const decodeRow = (rows: ReadonlyArray<unknown>, onEmpty: () => NotFound) =>
        Effect.map(firstRow(Row, rows, onEmpty), toDraft)
      const decodeAll = Schema.decodeUnknownEffect(Schema.Array(Row))
      const encodePayload = (payload: DraftPayload) => JSON.stringify(Schema.encodeSync(DraftPayload)(payload))
      const encodeActor = (actor: Actor) => JSON.stringify(Schema.encodeSync(Actor)(actor))
      const notFound = (id: string) => new NotFound({ resource: "draft", id })

      const create = Effect.fn("Drafts.create")(function* (input: NewDraft) {
        const id = DraftId.make(yield* ids.next)
        const rows = yield* sql`
          INSERT INTO accounting.drafts (id, ledger_id, import_id, position, submitted_by, payload)
          VALUES (${id}, ${input.ledgerId}, ${input.from?.importId ?? null}, ${input.from?.position ?? null},
                  ${encodeActor(input.submittedBy)}::jsonb, ${encodePayload(input.payload)}::jsonb)
          RETURNING ${columns}`
        return yield* decodeRow(rows, () => notFound(id))
      }, Effect.orDie)

      const list = Effect.fn("Drafts.list")(function* (ledgerId: LedgerId, importId?: BankImportId) {
        const rows = yield* sql`
          SELECT ${columns} FROM accounting.drafts
          WHERE ledger_id = ${ledgerId} ${importId === undefined ? sql`` : sql`AND import_id = ${importId}`}
          ORDER BY created_at, position NULLS LAST, id`
        return (yield* decodeAll(rows)).map(toDraft)
      }, Effect.orDie)

      const lockPending = Effect.fn("Drafts.lockPending")(function* (ledgerId: LedgerId, id: DraftId) {
        const rows = yield* Effect.orDie(
          sql`SELECT ${columns} FROM accounting.drafts WHERE id = ${id} AND ledger_id = ${ledgerId} FOR UPDATE`,
        )
        const draft = yield* decodeRow(rows, () => notFound(id))
        if (draft.status !== "pending") return yield* new Conflict({ message: `The draft is ${draft.status} already` })
        return draft
      })

      const edit = Effect.fn("Drafts.edit")(function* (
        ledgerId: LedgerId,
        id: DraftId,
        version: number,
        payload: DraftPayload,
      ) {
        const draft = yield* lockPending(ledgerId, id)
        if (draft.version !== version) return yield* new StaleVersion({ resource: "draft", id })
        const rows = yield* Effect.orDie(sql`
          UPDATE accounting.drafts SET payload = ${encodePayload(payload)}::jsonb, version = version + 1
          WHERE id = ${id} RETURNING ${columns}`)
        return yield* decodeRow(rows, () => notFound(id))
      })

      const decide = Effect.fn("Drafts.decide")(function* (
        ledgerId: LedgerId,
        id: DraftId,
        decision: { readonly status: "approved" | "rejected"; readonly by: Actor; readonly entryId: EntryId | null },
      ) {
        yield* lockPending(ledgerId, id)
        const rows = yield* Effect.orDie(sql`
          UPDATE accounting.drafts
          SET status = ${decision.status}, decided_by = ${encodeActor(decision.by)}::jsonb, decided_at = now(),
              entry_id = ${decision.entryId}, version = version + 1
          WHERE id = ${id} RETURNING ${columns}`)
        return yield* decodeRow(rows, () => notFound(id))
      })

      return Drafts.of({ create, list, lockPending, edit, decide })
    }),
  )
}
