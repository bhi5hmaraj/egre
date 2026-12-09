// Shared helpers for the command tests: actors, forms and readers of what a
// caller can observe (the command log, row changes, the outbox, OpenFGA).
import { Category, type EntryForm, entryRecord, Ledger, Paise } from "@egre/accounting"
import { Dispatcher, memberAdd, roleGrant, spaceCreate } from "@egre/commands"
import {
  type Actor,
  AgentActor,
  CalendarDate,
  Handle,
  type LedgerId,
  type Member,
  Slug,
  type SpaceId,
  SystemActor,
  UserActor,
  UserId,
} from "@egre/domain"
import { Effect, Schema } from "effect"
import { SqlClient } from "effect/sql"

export const user = (name: string) => new UserActor({ userId: UserId.make(name) })
export const agentFor = (name: string) => new AgentActor({ agentId: "claude", onBehalfOf: UserId.make(name) })
export const system = new SystemActor({ job: "test" })

// The cast of the Coorg retreat: Asha keeps the books and attended; Ravi and
// Meera attended; Stranger has nothing to do with it.
export const asha = user("asha")
export const ravi = user("ravi")
export const meera = user("meera")
export const stranger = user("stranger")

export const paise = (rupees: number) => Paise.make(Math.round(rupees * 100))
export const date = CalendarDate.make("2026-01-10")
export const header = { date, payee: "Homestay", memo: "", source: "manual", sourceRef: null } as const
export const ref = (member: Member) => ({ id: member.id, handle: member.handle })

// Asha creates the Coorg retreat, and its books open in the same call: the
// app turns accounting on by default (D76). She is its owner and its first
// member.
export const createRetreat = (owner: UserActor = asha, slug = "coorg") =>
  Effect.gen(function* () {
    const dispatcher = yield* Dispatcher
    const { space, member, modules } = yield* dispatcher.run(
      spaceCreate,
      {
        kind: "event",
        slug: Slug.make(slug),
        name: "Coorg retreat",
        handle: Handle.make(owner.userId),
        displayName: owner.userId,
      },
      owner,
    )
    const ledger = yield* Schema.decodeUnknownEffect(Ledger)(modules["accounting"]).pipe(Effect.orDie)
    return { space, ledger, member }
  })

export const addMember = (spaceId: SpaceId, handle: string, actor: Actor = asha) =>
  Effect.gen(function* () {
    const dispatcher = yield* Dispatcher
    return yield* dispatcher.run(
      memberAdd,
      { spaceId, handle: Handle.make(handle), displayName: handle, email: null },
      actor,
    )
  })

export const grant = (spaceId: SpaceId, to: UserActor, role: "owner" | "admin" | "participant", actor = asha) =>
  Effect.gen(function* () {
    const dispatcher = yield* Dispatcher
    return yield* dispatcher.run(roleGrant, { spaceId, userId: to.userId, role }, actor)
  })

export const record = (ledgerId: LedgerId, form: EntryForm, actor: Actor = asha) =>
  Effect.gen(function* () {
    const dispatcher = yield* Dispatcher
    return yield* dispatcher.run(entryRecord, { ledgerId, form }, actor)
  })

// A spend of `amount` paid by `payer` from their own pocket.
export const frontedSpend = (payer: Member, amount: number, category = "Accommodation"): EntryForm => ({
  _tag: "spend",
  ...header,
  amount: paise(amount),
  category: Category.make(category),
  subcategory: null,
  paidBy: { _tag: "Fronted", member: ref(payer) },
})

// A ticket payment from `member` into the bank account.
export const payment = (member: Member, amount: number): EntryForm => ({
  _tag: "payment",
  ...header,
  payee: member.displayName,
  member: ref(member),
  amount: paise(amount),
  receivedBy: { _tag: "Bank", name: Slug.make("hdfc") },
})

// Rows a caller can read back, as egre_app.
export const commandLogRows = (name?: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    return (yield* sql`
      SELECT id, name, module, space_id, actor, roles, input, status, result, error, self_approved, idempotency_key,
        parent_id
      FROM command_log ${name === undefined ? sql`` : sql`WHERE name = ${name}`} ORDER BY recorded_at, id`) as ReadonlyArray<
      Record<string, any>
    >
  }).pipe(Effect.orDie)

export const count = (table: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{ n: number }>`SELECT count(*)::int AS n FROM ${sql(table)}`
    return rows[0]!.n
  }).pipe(Effect.orDie)

export const unsentOutboxRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<{ n: number }>`SELECT count(*)::int AS n FROM authz_outbox WHERE sent_at IS NULL`
  return rows[0]!.n
}).pipe(Effect.orDie)
