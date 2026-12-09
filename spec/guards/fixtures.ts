// Shared fixtures for the database guard tests (D62, layer 5).
import { AccountPath, Books, type EntryKind, Ledgers, NewEntry, Paise, Posting } from "@egre/accounting"
import { Members, Spaces } from "@egre/db"
import { asCommand } from "@egre/db/testing"
import { CalendarDate, type EntryId, Handle, type LedgerId, type MemberId, OrgId, Slug, type SpaceId } from "@egre/domain"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"
import { SqlError } from "effect/sql/SqlError"

export const orgId = OrgId.make("00000000-0000-7000-8000-00000000000a")

// A space, an event called Retreat, and its ledger (D74).
export const makeSpace = (slug = "retreat") =>
  asCommand(
    Effect.gen(function* () {
      const spaces = yield* Spaces
      return yield* spaces.create({ orgId, kind: "event", slug: Slug.make(slug), name: "Retreat" })
    }),
    { name: "space.create" },
  ).pipe(Effect.orDie)

export const makeLedger = (slug = "retreat") =>
  Effect.gen(function* () {
    const space = yield* makeSpace(slug)
    return yield* asCommand(
      Effect.gen(function* () {
        const ledgers = yield* Ledgers
        return yield* ledgers.create(space.id)
      }),
      { name: "ledger.create", module: "accounting", spaceId: space.id },
    ).pipe(Effect.orDie)
  })

export const makeMember = (spaceId: SpaceId, handle: string) =>
  asCommand(
    Effect.gen(function* () {
      const members = yield* Members
      return yield* members.create({ spaceId, handle: Handle.make(handle), displayName: handle, email: null })
    }),
    { name: "member.add", spaceId },
  ).pipe(Effect.orDie)

export const posting = (account: string, amount: number, memberId: MemberId | null = null) =>
  new Posting({ account: AccountPath.make(account), amount: Paise.make(amount), memberId })

export const newEntry = (
  postings: ReadonlyArray<Posting>,
  overrides: { readonly kind?: EntryKind; readonly reversesId?: EntryId | null; readonly reason?: string | null } = {},
) =>
  new NewEntry({
    date: CalendarDate.make("2026-01-10"),
    kind: overrides.kind ?? "spend",
    payee: "Homestay",
    memo: "",
    postings,
    reversesId: overrides.reversesId ?? null,
    reason: overrides.reason ?? null,
    source: "manual",
    sourceRef: null,
  })

// A spend of `amount` paise from the ledger's bank account into
// Expenses:Accommodation. A bank account needs no member, so it fits any ledger.
export const spend = (amount: number) =>
  newEntry([posting("Expenses:Accommodation", amount), posting("Assets:Bank:main", -amount)])

export const append = (ledgerId: LedgerId, entry: NewEntry) =>
  asCommand(
    Effect.gen(function* () {
      const books = yield* Books
      return yield* books.append(ledgerId, entry)
    }),
    { name: "entry.record", module: "accounting" },
  )

// Inserts one entry and its postings with raw SQL as egre_app, bypassing
// every check in Books. Runs inside the caller's transaction.
export const rawEntry = (input: {
  readonly id: string
  readonly ledgerId: LedgerId
  readonly seq: number
  readonly amounts: ReadonlyArray<number>
  // One account per amount. Expenses:Food for each by default.
  readonly accounts?: ReadonlyArray<string>
  readonly kind?: string
  readonly reversesId?: string | null
  readonly reason?: string | null
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`
      INSERT INTO accounting.entries (id, ledger_id, seq, date, kind, payee, source, reverses_id, reason)
      VALUES (${input.id}, ${input.ledgerId}, ${input.seq}, '2026-01-10', ${input.kind ?? "spend"}, 'Raw',
              'manual', ${input.reversesId ?? null}, ${input.reason ?? null})`
    let position = 0
    for (const amount of input.amounts) {
      yield* sql`
        INSERT INTO accounting.postings (entry_id, ledger_id, position, account, amount)
        VALUES (${input.id}, ${input.ledgerId}, ${position}, ${input.accounts?.[position] ?? "Expenses:Food"}, ${amount})`
      position += 1
    }
  })

// Inserts a command log row and sets egre.command_id, with raw SQL, inside
// the caller's transaction, so that raw entries have a command.
export const rawCommand = (id: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`SELECT set_config('egre.command_id', ${id}, true)`
    yield* sql`
      INSERT INTO command_log (id, name, actor, input, effects, status, started_at, finished_at)
      VALUES (${id}, 'test.raw', '{"_tag":"system","job":"test"}'::jsonb, '{}'::jsonb, '{post}', 'succeeded', now(), now())`
  })

// The SQLSTATE and constraint of a failed statement.
export const pgError = (error: unknown) => {
  if (!(error instanceof SqlError)) throw new Error(`Expected a SqlError, got ${String(error)}`)
  const cause = error.reason.cause as { readonly code?: string; readonly constraint?: string; readonly message?: string }
  return { reason: error.reason._tag, code: cause.code, constraint: cause.constraint, message: cause.message }
}

let counter = 0
// A fresh UUIDv7-shaped id for raw inserts.
export const rawId = () => {
  counter += 1
  return `00000000-0000-7000-8000-${(0xf00000000000 + counter).toString(16)}`
}
