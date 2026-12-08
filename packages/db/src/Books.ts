import {
  AccountBalance,
  AccountPath,
  CalendarDate,
  CommandId,
  Conflict,
  Entry,
  EntryId,
  EntryKind,
  EntrySeq,
  EntrySource,
  Ids,
  InvalidEntry,
  LedgerId,
  MemberBalance,
  MemberId,
  NewEntry,
  NotFound,
  Paise,
  PeriodClosed,
  Posting,
  type ReversalInput,
  Unbalanced,
} from "@egre/domain"
import { reverse as reversalOf, validateEntry } from "@egre/ledger"
import { Context, Effect, Layer, Schema, SchemaTransformation } from "effect"
import { SqlClient } from "effect/sql"
import { isForeignKeyViolation, isUniqueViolation } from "./internal.ts"

// Postgres bigint arrives from @effect/sql-pg 4.2.1 as a JS bigint (not a
// string). Decode it to Paise with this schema, never with Number(...) by hand.
export const PaiseFromBigInt = Schema.BigInt.pipe(
  Schema.decodeTo(
    Paise,
    SchemaTransformation.transform({
      decode: (amount: bigint) => Number(amount),
      encode: (amount: number) => BigInt(amount),
    }),
  ),
)

export interface AppendOptions {
  // D51: the actor posted an entry in which their own member has a posting.
  readonly selfApproved?: boolean
}

export interface ListOptions {
  // Only entries with a larger number.
  readonly afterSeq?: number
  readonly limit?: number
}

// Entries are insert-only, so there is no update here (D3). A correction is
// `reverse` plus a new `append`.
//
// Every write must run inside Db.withCommand: the entry records the command
// that created it, and the command's log row must exist by commit (D36, D38).
export class Books extends Context.Service<Books, {
  // Numbers the entry with the ledger's next number, with no gaps (D3). The
  // ledger core's validateEntry checks the entry (D61).
  // Unbalanced: the postings do not sum to zero.
  // InvalidEntry: anything else validateEntry refuses; a posting that names
  //   a member of another ledger; a reversal that is not the reversed entry
  //   negated, with its payee and memo (D40).
  // NotFound: no such ledger, or the reversed entry is not in it.
  // PeriodClosed: the ledger is closed.
  // Conflict: the reversed entry has been reversed already.
  readonly append: (
    ledgerId: LedgerId,
    entry: NewEntry,
    options?: AppendOptions,
  ) => Effect.Effect<Entry, Unbalanced | InvalidEntry | NotFound | PeriodClosed | Conflict>
  // Appends the reversal of an entry, as the ledger core builds it: the same
  // postings negated, payee and memo kept, with a reason (D40).
  // Conflict: the entry has been reversed already.
  readonly reverse: (
    ledgerId: LedgerId,
    entryId: EntryId,
    input: ReversalInput,
    options?: AppendOptions,
  ) => Effect.Effect<Entry, NotFound | PeriodClosed | Conflict | InvalidEntry>
  readonly get: (ledgerId: LedgerId, entryId: EntryId) => Effect.Effect<Entry, NotFound>
  // Entries in number order, with their postings.
  readonly list: (ledgerId: LedgerId, options?: ListOptions) => Effect.Effect<ReadonlyArray<Entry>>
  // The balance of every account that has a posting, by account path.
  readonly accountBalances: (ledgerId: LedgerId) => Effect.Effect<ReadonlyArray<AccountBalance>>
  // The balance of every member account, by member and then account.
  readonly memberBalances: (ledgerId: LedgerId) => Effect.Effect<ReadonlyArray<MemberBalance>>
}>()("egre/db/Books") {
  static readonly layer = Layer.effect(
    Books,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const ids = yield* Ids

      const EntryRow = Schema.Struct({
        id: EntryId,
        ledgerId: LedgerId,
        seq: EntrySeq,
        date: CalendarDate,
        kind: EntryKind,
        payee: Schema.NonEmptyString,
        memo: Schema.String,
        reversesId: Schema.NullOr(EntryId),
        reason: Schema.NullOr(Schema.NonEmptyString),
        source: EntrySource,
        sourceRef: Schema.NullOr(Schema.String),
        commandId: CommandId,
        selfApproved: Schema.Boolean,
      })
      const PostingRow = Schema.Struct({
        entryId: EntryId,
        account: AccountPath,
        amount: PaiseFromBigInt,
        memberId: Schema.NullOr(MemberId),
      })
      const decodeEntries = Schema.decodeUnknownEffect(Schema.Array(EntryRow))
      const decodePostings = Schema.decodeUnknownEffect(Schema.Array(PostingRow))
      const decodeAccountBalances = Schema.decodeUnknownEffect(
        Schema.Array(Schema.Struct({ account: AccountPath, amount: PaiseFromBigInt })),
      )
      const decodeMemberBalances = Schema.decodeUnknownEffect(
        Schema.Array(Schema.Struct({ memberId: MemberId, account: AccountPath, amount: PaiseFromBigInt })),
      )

      const entryColumns = sql.literal(
        "id, ledger_id, seq, date, kind, payee, memo, reverses_id, reason, source, source_ref, command_id, self_approved",
      )

      // Loads entries with their postings, in number order.
      const load = (where: ReturnType<typeof sql.and>, limit: number | undefined) =>
        Effect.gen(function* () {
          const entryRows = yield* decodeEntries(
            yield* sql`SELECT ${entryColumns} FROM entries WHERE ${where} ORDER BY seq ${
              limit === undefined ? sql.literal("") : sql`LIMIT ${limit}`
            }`,
          )
          if (entryRows.length === 0) return []
          const postingRows = yield* decodePostings(
            yield* sql`
              SELECT entry_id, account, amount, member_id FROM postings
              WHERE entry_id = ANY(${entryRows.map((e) => e.id)}::uuid[])
              ORDER BY entry_id, position`,
          )
          const byEntry = new Map<string, Array<Posting>>()
          for (const p of postingRows) {
            const list = byEntry.get(p.entryId) ?? []
            list.push(new Posting({ account: p.account, amount: p.amount, memberId: p.memberId }))
            byEntry.set(p.entryId, list)
          }
          return entryRows.map((row) => new Entry({ ...row, postings: byEntry.get(row.id) ?? [] }))
        }).pipe(Effect.orDie)

      // postings.position is a smallint.
      const maxPostings = 32767

      // Whether `entry` is exactly the reversal the ledger core builds.
      const sameReversal = (entry: NewEntry, expected: NewEntry) =>
        entry.payee === expected.payee &&
        entry.memo === expected.memo &&
        entry.postings.length === expected.postings.length &&
        entry.postings.every((p, i) => {
          const q = expected.postings[i]!
          return p.account === q.account && p.amount === q.amount && p.memberId === q.memberId
        })

      // Takes the next number. The UPDATE locks the ledger's row until the
      // transaction ends, so concurrent appends queue here, and a rollback
      // gives the number back (D3, D56).
      const nextSeq = (ledgerId: LedgerId) =>
        Effect.gen(function* () {
          const taken = yield* sql<{ seq: number; commandId: string | null }>`
            UPDATE ledgers SET next_seq = next_seq + 1
            WHERE id = ${ledgerId} AND status = 'open'
            RETURNING next_seq - 1 AS seq, egre_command_id() AS command_id`.pipe(Effect.orDie)
          if (taken.length === 0) {
            const found = yield* sql<{ status: string }>`SELECT status FROM ledgers WHERE id = ${ledgerId}`.pipe(
              Effect.orDie,
            )
            if (found.length === 0) return yield* new NotFound({ resource: "ledger", id: ledgerId })
            return yield* new PeriodClosed({ ledgerId })
          }
          const { commandId, seq } = taken[0]!
          if (commandId === null) {
            return yield* Effect.die(new Error("Books writes must run inside Db.withCommand"))
          }
          return { seq, commandId }
        })

      // Writes an entry that has been checked.
      const insert = Effect.fnUntraced(function* (ledgerId: LedgerId, entry: NewEntry, options?: AppendOptions) {
        if (entry.postings.length > maxPostings) {
          return yield* new InvalidEntry({ message: "An entry has too many postings" })
        }
        const id = EntryId.make(yield* ids.next)
        const selfApproved = options?.selfApproved ?? false
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const { commandId, seq } = yield* nextSeq(ledgerId)
            yield* sql`
              INSERT INTO entries ${
                sql.insert({
                  id,
                  ledgerId,
                  seq,
                  date: entry.date,
                  kind: entry.kind,
                  payee: entry.payee,
                  memo: entry.memo,
                  reversesId: entry.reversesId,
                  reason: entry.reason,
                  source: entry.source,
                  sourceRef: entry.sourceRef,
                  selfApproved,
                })
              }`.pipe(
              Effect.catchIf(isUniqueViolation("entries_reversed_once"), () =>
                Effect.fail(new Conflict({ message: `Entry ${entry.reversesId} has been reversed already` })),
              ),
              Effect.catchIf(isForeignKeyViolation("entries_reverses_fk"), () =>
                Effect.fail(new NotFound({ resource: "entry", id: entry.reversesId ?? "" })),
              ),
            )
            const [first, ...rest] = entry.postings.map((p, position) => ({
              entryId: id,
              ledgerId,
              position,
              account: p.account,
              amount: p.amount,
              memberId: p.memberId,
            }))
            yield* sql`INSERT INTO postings ${sql.insert([first!, ...rest])}`.pipe(
              Effect.catchIf(isForeignKeyViolation("postings_member_fk"), () =>
                Effect.fail(new InvalidEntry({ message: "A posting names a member that is not in this ledger" })),
              ),
            )
            return new Entry({
              id,
              ledgerId,
              seq: EntrySeq.make(seq),
              date: entry.date,
              kind: entry.kind,
              payee: entry.payee,
              memo: entry.memo,
              postings: entry.postings,
              reversesId: entry.reversesId,
              reason: entry.reason,
              source: entry.source,
              sourceRef: entry.sourceRef,
              commandId: CommandId.make(commandId),
              selfApproved,
            })
          }),
        ).pipe(Effect.catchTag("SqlError", Effect.die))
      })

      const get = Effect.fn("Books.get")(function* (ledgerId: LedgerId, entryId: EntryId) {
        const found = yield* load(sql.and([sql`ledger_id = ${ledgerId}`, sql`id = ${entryId}`]), undefined)
        if (found.length === 0) return yield* new NotFound({ resource: "entry", id: entryId })
        return found[0]!
      })

      const append = Effect.fn("Books.append")(function* (
        ledgerId: LedgerId,
        entry: NewEntry,
        options?: AppendOptions,
      ) {
        yield* Effect.fromResult(validateEntry(entry))
        if (entry.reversesId !== null && entry.reason !== null) {
          const target = yield* get(ledgerId, entry.reversesId)
          const expected = yield* Effect.fromResult(
            reversalOf(target, { date: entry.date, reason: entry.reason, source: entry.source, sourceRef: entry.sourceRef }),
          )
          if (!sameReversal(entry, expected)) {
            return yield* new InvalidEntry({
              message: `A reversal posts the postings of entry ${target.seq} negated, with its payee and memo`,
            })
          }
        }
        return yield* insert(ledgerId, entry, options)
      })

      const reverse = Effect.fn("Books.reverse")(function* (
        ledgerId: LedgerId,
        entryId: EntryId,
        input: ReversalInput,
        options?: AppendOptions,
      ) {
        const original = yield* get(ledgerId, entryId)
        return yield* insert(ledgerId, yield* Effect.fromResult(reversalOf(original, input)), options)
      })

      const list = Effect.fn("Books.list")(function* (ledgerId: LedgerId, options?: ListOptions) {
        return yield* load(
          sql.and([sql`ledger_id = ${ledgerId}`, sql`seq > ${options?.afterSeq ?? 0}`]),
          options?.limit,
        )
      })

      const accountBalances = Effect.fn("Books.accountBalances")(function* (ledgerId: LedgerId) {
        const rows = yield* sql`
          SELECT account, sum(amount)::bigint AS amount FROM postings
          WHERE ledger_id = ${ledgerId} GROUP BY account ORDER BY account`.pipe(Effect.orDie)
        const decoded = yield* Effect.orDie(decodeAccountBalances(rows))
        return decoded.map((b) => new AccountBalance(b))
      })

      const memberBalances = Effect.fn("Books.memberBalances")(function* (ledgerId: LedgerId) {
        const rows = yield* sql`
          SELECT member_id, account, sum(amount)::bigint AS amount FROM postings
          WHERE ledger_id = ${ledgerId} AND member_id IS NOT NULL
          GROUP BY member_id, account ORDER BY member_id, account`.pipe(Effect.orDie)
        const decoded = yield* Effect.orDie(decodeMemberBalances(rows))
        return decoded.map((b) => new MemberBalance(b))
      })

      return Books.of({ append, reverse, get, list, accountBalances, memberBalances })
    }),
  )
}
