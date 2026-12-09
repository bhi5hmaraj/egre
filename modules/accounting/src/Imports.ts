import { firstRow, isForeignKeyViolation, isUniqueViolation } from "@egre/db"
import { Conflict, Ids, type LedgerId, NotFound, type UserId } from "@egre/domain"
import { Context, Effect, Layer, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { type FileKind, Import, type ImportOutcome, type Sha256 } from "./importing.ts"
import { BankImportId } from "./values.ts"

export interface NewImport {
  readonly ledgerId: LedgerId
  readonly filename: string
  readonly kind: FileKind
  readonly bytes: Uint8Array
  readonly sha256: Sha256
  readonly uploadedBy: UserId
}

// An import waiting for the extractor, with its file.
export interface PendingImport {
  readonly id: BankImportId
  readonly ledgerId: LedgerId
  readonly filename: string
  readonly kind: FileKind
  readonly uploadedBy: UserId
  readonly bytes: Uint8Array
}

// Uploaded files in accounting.imports (D9). Writes run inside a command
// (Db.withCommand): the insert names its command, and every change writes a
// row change (D36, D40).
export class Imports extends Context.Service<Imports, {
  // Conflict: this ledger has the same file being read or read already (a
  // failed import does not count). NotFound: no
  // such ledger.
  readonly create: (input: NewImport) => Effect.Effect<Import, Conflict | NotFound>
  readonly get: (ledgerId: LedgerId, id: BankImportId) => Effect.Effect<Import, NotFound>
  // Newest first.
  readonly list: (ledgerId: LedgerId) => Effect.Effect<ReadonlyArray<Import>>
  // Records what the extractor made of a pending import: ready with the
  // number of rows it dropped, or failed with the reason. Conflict: it is
  // not pending.
  readonly finish: (ledgerId: LedgerId, id: BankImportId, outcome: ImportOutcome) => Effect.Effect<Import, NotFound | Conflict>
  // The oldest pending imports, with their files, for the extractor.
  readonly pending: (limit: number) => Effect.Effect<ReadonlyArray<PendingImport>>
}>()("egre/accounting/Imports") {
  static readonly layer = Layer.effect(
    Imports,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const ids = yield* Ids

      const columns = sql.literal("id, ledger_id, filename, kind, sha256, uploaded_by, status, error, dropped_rows")
      const decodeAll = Schema.decodeUnknownEffect(Schema.Array(Import))
      const notFound = (id: string) => new NotFound({ resource: "import", id })

      const create = Effect.fn("Imports.create")(function* (input: NewImport) {
        const id = BankImportId.make(yield* ids.next)
        const rows = yield* sql`
          INSERT INTO accounting.imports ${sql.insert({
            id,
            ledgerId: input.ledgerId,
            filename: input.filename,
            kind: input.kind,
            // node-postgres sends a Buffer as bytea.
            bytes: Buffer.from(input.bytes),
            sha256: input.sha256,
            uploadedBy: input.uploadedBy,
          })}
          RETURNING ${columns}`.pipe(
          Effect.catchIf(isUniqueViolation("imports_sha256_unique"), () =>
            Effect.fail(new Conflict({ message: "This file is imported into this event already: its drafts are on the Expenses tab" })),
          ),
          Effect.catchIf(isForeignKeyViolation("imports_ledger_space_fk"), () =>
            Effect.fail(new NotFound({ resource: "ledger", id: input.ledgerId })),
          ),
          Effect.catchTag("SqlError", Effect.die),
        )
        return yield* firstRow(Import, rows, () => notFound(id))
      })

      const get = Effect.fn("Imports.get")(function* (ledgerId: LedgerId, id: BankImportId) {
        const rows = yield* Effect.orDie(
          sql`SELECT ${columns} FROM accounting.imports WHERE id = ${id} AND ledger_id = ${ledgerId}`,
        )
        return yield* firstRow(Import, rows, () => notFound(id))
      })

      const list = Effect.fn("Imports.list")(function* (ledgerId: LedgerId) {
        const rows = yield* sql`
          SELECT ${columns} FROM accounting.imports WHERE ledger_id = ${ledgerId} ORDER BY created_at DESC, id DESC`
        return yield* decodeAll(rows)
      }, Effect.orDie)

      const finish = Effect.fn("Imports.finish")(function* (ledgerId: LedgerId, id: BankImportId, outcome: ImportOutcome) {
        const set = outcome._tag === "Extracted"
          ? { status: "ready", error: null, droppedRows: outcome.dropped }
          : { status: "failed", error: outcome.error, droppedRows: 0 }
        const rows = yield* Effect.orDie(sql`
          UPDATE accounting.imports SET ${sql.update(set)}
          WHERE id = ${id} AND ledger_id = ${ledgerId} AND status = 'pending'
          RETURNING ${columns}`)
        if (rows.length > 0) return yield* firstRow(Import, rows, () => notFound(id))
        const found = yield* get(ledgerId, id)
        return yield* new Conflict({ message: `The import is ${found.status} already` })
      })

      const decodePending = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({
        id: BankImportId,
        ledgerId: Import.fields.ledgerId,
        filename: Schema.String,
        kind: Import.fields.kind,
        uploadedBy: Import.fields.uploadedBy,
        bytes: Schema.Uint8Array,
      })))

      const pending = Effect.fn("Imports.pending")(function* (limit: number) {
        const rows = yield* sql`
          SELECT id, ledger_id, filename, kind, uploaded_by, bytes FROM accounting.imports
          WHERE status = 'pending' ORDER BY created_at, id LIMIT ${limit}`
        return yield* decodePending(rows)
      }, Effect.orDie)

      return Imports.of({ create, get, list, finish, pending })
    }),
  )
}
