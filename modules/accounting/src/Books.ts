import { isCheckViolation, isForeignKeyViolation, isNotNullViolation, isUniqueViolation } from "@egre/db"
import { CalendarDate, CommandId, Conflict, EntryId, Ids, LedgerId, MemberId, NotFound } from "@egre/domain"
import { Context, Effect, Layer, Schema, SchemaTransformation } from "effect"
import { SqlClient } from "effect/sql"
import { InvalidEntry, PeriodClosed, Unbalanced } from "./errors.ts"
import { reverse as reversalOf, validateEntry } from "./ledger/index.ts"
import {
  AccountBalance,
  Entry,
  EntryKind,
  EntrySource,
  MemberBalance,
  NewEntry,
  Posting,
  type ReversalInput,
} from "./records.ts"
import { AccountPath, EntrySeq, maxPostingPaise, Paise } from "./values.ts"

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
// that created it, and by commit that command must be logged in the same
// transaction, as a successful post command (D36, D38, D55).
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
  // Summed as bigint. Conflict: a balance is beyond the numbers Paise holds
  // exactly, so it cannot be shown as one.
  readonly accountBalances: (ledgerId: LedgerId) => Effect.Effect<ReadonlyArray<AccountBalance>, Conflict>
  // The balance of every member account, by member and then account. As
  // accountBalances, Conflict for a balance beyond Paise.
  readonly memberBalances: (ledgerId: LedgerId) => Effect.Effect<ReadonlyArray<MemberBalance>, Conflict>
}>()("egre/accounting/Books") {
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
      // Sums stay bigint until they are checked, so a total beyond Paise is
      // a typed failure, not a decoding defect.
      const decodeAccountBalances = Schema.decodeUnknownEffect(
        Schema.Array(Schema.Struct({ account: AccountPath, amount: Schema.BigInt })),
      )
      const decodeMemberBalances = Schema.decodeUnknownEffect(
        Schema.Array(Schema.Struct({ memberId: MemberId, account: AccountPath, amount: Schema.BigInt })),
      )
      const maxSafe = BigInt(Number.MAX_SAFE_INTEGER)
      const toPaise = (account: AccountPath, total: bigint): Effect.Effect<Paise, Conflict> =>
        total > maxSafe || total < -maxSafe
          ? Effect.fail(new Conflict({ message: `The balance of ${account} is too large to show` }))
          : Effect.succeed(Paise.make(Number(total)))

      const entryColumns = sql.literal(
        "id, ledger_id, seq, date, kind, payee, memo, reverses_id, reason, source, source_ref, command_id, self_approved",
      )

      // Loads entries with their postings, in number order.
      const load = (where: ReturnType<typeof sql.and>, limit: number | undefined) =>
        Effect.gen(function* () {
          const entryRows = yield* decodeEntries(
            yield* sql`SELECT ${entryColumns} FROM accounting.entries WHERE ${where} ORDER BY seq ${
              limit === undefined ? sql.literal("") : sql`LIMIT ${limit}`
            }`,
          )
          if (entryRows.length === 0) return []
          const postingRows = yield* decodePostings(
            yield* sql`
              SELECT entry_id, account, amount, member_id FROM accounting.postings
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

      // Writes an entry that has been checked.
      const insert = Effect.fnUntraced(function* (ledgerId: LedgerId, entry: NewEntry, options?: AppendOptions) {
        if (entry.postings.length > maxPostings) {
          return yield* new InvalidEntry({ message: "An entry has too many postings" })
        }
        // postings_amount_bound: a charge of many lines can total more than
        // one amount may be.
        if (entry.postings.some((p) => Math.abs(p.amount) > maxPostingPaise)) {
          return yield* new InvalidEntry({ message: "A posting is over ₹1,000 crore, the most one may be" })
        }
        const id = EntryId.make(yield* ids.next)
        const selfApproved = options?.selfApproved ?? false
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            // The database numbers the entry (accounting.entry_number) and fills in
            // the command from egre.command_id.
            const inserted = yield* sql<{ seq: number; commandId: string }>`
              INSERT INTO accounting.entries ${
                sql.insert({
                  id,
                  ledgerId,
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
              } RETURNING seq, command_id`.pipe(
              Effect.catchIf(isNotNullViolation("command_id"), () =>
                Effect.die(new Error("Books writes must run inside Db.withCommand")),
              ),
              Effect.catchIf(isForeignKeyViolation("entries_ledger_fk"), () =>
                Effect.fail(new NotFound({ resource: "ledger", id: ledgerId })),
              ),
              Effect.catchIf(isCheckViolation("entries_ledger_open"), () => Effect.fail(new PeriodClosed({ ledgerId }))),
              Effect.catchIf(isUniqueViolation("entries_reversed_once"), () =>
                Effect.fail(new Conflict({ message: `Entry ${entry.reversesId} has been reversed already` })),
              ),
              Effect.catchIf(isForeignKeyViolation("entries_reverses_fk"), () =>
                Effect.fail(new NotFound({ resource: "entry", id: entry.reversesId ?? "" })),
              ),
            )
            const { commandId, seq } = inserted[0]!
            const [first, ...rest] = entry.postings.map((p, position) => ({
              entryId: id,
              ledgerId,
              position,
              account: p.account,
              amount: p.amount,
              memberId: p.memberId,
            }))
            yield* sql`INSERT INTO accounting.postings ${sql.insert([first!, ...rest])}`.pipe(
              Effect.catchIf(isForeignKeyViolation("postings_member_fk"), () =>
                Effect.fail(new InvalidEntry({ message: "A posting names a member that is not in this ledger" })),
              ),
              Effect.catchIf(isCheckViolation("postings_member_account"), () =>
                Effect.fail(new InvalidEntry({ message: "A posting on a member's account names another member" })),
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
          SELECT account, sum(amount)::bigint AS amount FROM accounting.postings
          WHERE ledger_id = ${ledgerId} GROUP BY account ORDER BY account`.pipe(Effect.orDie)
        const decoded = yield* Effect.orDie(decodeAccountBalances(rows))
        return yield* Effect.forEach(decoded, (b) =>
          Effect.map(toPaise(b.account, b.amount), (amount) => new AccountBalance({ account: b.account, amount })))
      })

      const memberBalances = Effect.fn("Books.memberBalances")(function* (ledgerId: LedgerId) {
        const rows = yield* sql`
          SELECT member_id, account, sum(amount)::bigint AS amount FROM accounting.postings
          WHERE ledger_id = ${ledgerId} AND member_id IS NOT NULL
          GROUP BY member_id, account ORDER BY member_id, account`.pipe(Effect.orDie)
        const decoded = yield* Effect.orDie(decodeMemberBalances(rows))
        return yield* Effect.forEach(decoded, (b) =>
          Effect.map(toPaise(b.account, b.amount), (amount) => new MemberBalance({ ...b, amount })))
      })

      return Books.of({ append, reverse, get, list, accountBalances, memberBalances })
    }),
  )
}
