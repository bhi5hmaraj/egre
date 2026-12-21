// The reference model (D63): what each command must return or fail with, and
// how it changes the state. It uses the ledger core and nothing else. The
// model-based test runs the same commands through dispatch and compares.
import {
  accountBalances,
  buildEntry,
  formOfDraft,
  contentBytes,
  fileKindOf,
  sha256Of,
  suggestFields,
  EntrySeq,
  exportJournal,
  memberBalances,
  membersOf,
  type Posting,
  ReversalInput,
  reverse,
  suggestSettlements,
} from "@egre/accounting"
import { type Catalog, type CommandName, defaultModules, modules as composedModules } from "@egre/api"
import { type Actor, EntryId, type Member as DomainMember } from "@egre/domain"
import { Result } from "effect"
import { isWrite, refusal, rolesOf, rules } from "./permissions.ts"
import {
  type Draft,
  type Entry,
  entriesIn,
  type Import,
  type Grant,
  type Invite,
  type Ledger,
  ledgerOf,
  type LogRow,
  type Member,
  membersIn,
  modulesOn,
  type RowChange,
  type Space,
  spaceOf,
  type State,
  userOf,
} from "./state.ts"

export type In<N extends CommandName> = (typeof Catalog)[N]["input"]["Type"]

export interface Call<N extends CommandName = CommandName> {
  readonly name: N
  readonly input: In<N>
  readonly actor: Actor
}

// What the real system assigned that the model cannot know in advance: new
// ids and invite tokens, taken from the real result.
export interface Fresh {
  readonly ledgerId?: string
  readonly spaceId?: string
  readonly memberId?: string
  readonly entryId?: string
  readonly inviteId?: string
  readonly token?: string
  readonly importId?: string
  // One for each row of an import.finish, in order.
  readonly draftIds?: ReadonlyArray<string>
}

export type Outcome =
  | { readonly _tag: "ok"; readonly value: unknown }
  | { readonly _tag: "error"; readonly error: string; readonly reason?: string }

export interface Step {
  readonly outcome: Outcome
  // Whether the actor passed the permission rules.
  readonly allowed: boolean
  readonly state: State
  readonly changes: ReadonlyArray<RowChange>
  // Which rule failed, when the command names it (Fail).
  readonly note?: string
}

// The modules the app composes, and those a new space turns on when its
// creator names none (D76).
const knownModules = composedModules.map((m) => m.id)

// Every person signed up with the address <their id>@example.com: the test
// user directory, a fact of the world the model runs in.
export const emailOf = (user: string) => `${user}@example.com`
// The other way, in any case of letters: who signed in with an address. No
// one signed in with an address at any other domain (D81).
export const userWithEmail = (email: string): string | null =>
  /^([^@]+)@example\.com$/.exec(email.toLowerCase())?.[1] ?? null

// How long an invite lives (D48).
const day = 24 * 60 * 60 * 1000
export const inviteLifetime = { member: 30 * day, admin: 7 * day, open: 30 * day } as const

// ---------------------------------------------------------------------------
// What callers see

export const memberView = (m: Member) => ({
  id: m.id,
  spaceId: m.spaceId,
  handle: m.handle,
  displayName: m.displayName,
  email: m.email,
  userId: m.userId,
})

const postingView = (p: Posting) => ({ account: p.account, amount: p.amount, memberId: p.memberId })

// An entry without its command id: the test checks that link on its own.
export const entryView = (e: Entry) => ({
  id: e.id,
  ledgerId: e.ledgerId,
  seq: e.seq,
  date: e.date,
  kind: e.kind,
  payee: e.payee,
  memo: e.memo,
  postings: e.postings.map(postingView),
  reversesId: e.reversesId,
  reason: e.reason,
  source: e.source,
  sourceRef: e.sourceRef,
  selfApproved: e.selfApproved,
})

export const spaceView = (x: Space) => ({ id: x.id, kind: x.kind, slug: x.slug, name: x.name, status: "open" })

export const ledgerView = (l: Ledger) => ({ id: l.id, spaceId: l.spaceId, currency: "INR", status: "open" })

export const logView = (row: LogRow) => ({
  name: row.name,
  module: row.module,
  spaceId: row.spaceId,
  actor: actorJson(row.actor),
  roles: row.roles,
  status: row.status,
  error: row.error,
  selfApproved: row.selfApproved,
  nested: row.nested,
})

export const importView = (i: Import) => ({
  id: i.id,
  ledgerId: i.ledgerId,
  filename: i.filename,
  kind: i.kind,
  sha256: i.sha256,
  uploadedBy: i.uploadedBy,
  status: i.status,
  error: i.error,
  droppedRows: i.droppedRows,
})

export const draftView = (d: Draft) => ({
  id: d.id,
  ledgerId: d.ledgerId,
  importId: d.importId,
  status: d.status,
  version: d.version,
  fields: { ...d.fields, among: [...d.fields.among] },
  counterparty: d.counterparty,
  confidence: d.confidence,
  entryId: d.entryId,
})

const byId = <T extends { readonly id: string }>(list: ReadonlyArray<T>) => [...list].sort((a, b) => cmp(a.id, b.id))

export const actorJson = (actor: Actor) =>
  actor._tag === "user"
    ? { _tag: "user", userId: actor.userId }
    : actor._tag === "agent"
    ? { _tag: "agent", agentId: actor.agentId, onBehalfOf: actor.onBehalfOf }
    : { _tag: "system", job: actor.job }

// The balance of each member account and custody account, by member, then
// account. Zero balances are left out.
export const memberAccountBalances = (entries: ReadonlyArray<Entry>) => {
  const totals = new Map<string, { memberId: string; account: string; amount: number }>()
  for (const p of entries.flatMap((e) => e.postings)) {
    if (p.memberId === null) continue
    const key = `${p.memberId} ${p.account}`
    const row = totals.get(key) ?? { memberId: p.memberId, account: p.account, amount: 0 }
    totals.set(key, { ...row, amount: row.amount + p.amount })
  }
  return [...totals.values()]
    .filter((b) => b.amount !== 0)
    .sort((a, b) => cmp(a.memberId, b.memberId) || cmp(a.account, b.account))
}

export const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

// ---------------------------------------------------------------------------
// Insights (ledger.insights), worked out posting by posting from the entries,
// with no SQL: what the database's sums must agree with.

const dayMs = 24 * 60 * 60 * 1000
const dayNumber = (date: string) => Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / dayMs
const dateOf = (day: number) => new Date(day * dayMs).toISOString().slice(0, 10)
// The Monday on or before a day (1970-01-01, day 0, was a Thursday).
const mondayOf = (day: number) => day - ((day + 3) % 7)

export const insightsOf = (entries: ReadonlyArray<Entry>) => {
  const add = (map: Map<string, number>, key: string, amount: number) => map.set(key, (map.get(key) ?? 0) + amount)
  const sources = new Map<string, number>()
  const categories = new Map<string, number>()
  const spentOn = new Map<string, number>()
  const net = new Map<string, number>()
  const share = new Map<string, number>()
  let bank = 0
  let cash = 0
  let members = 0
  let other = 0
  for (const entry of entries) {
    const income = entry.postings.filter((p) => p.account.startsWith("Income:")).reduce((t, p) => t + p.amount, 0)
    for (const p of entry.postings) {
      const [top, second = ""] = p.account.split(":")
      if (top === "Income") add(sources, second, -p.amount)
      else if (top === "Expenses") {
        add(categories, second, p.amount)
        add(spentOn, entry.date, p.amount)
      } else if (p.account.startsWith("Assets:Bank:")) bank += p.amount
      else if (p.account.startsWith("Assets:Custody:")) cash += p.amount
      else if (p.account.startsWith("Assets:Members:")) {
        members += p.amount
        add(net, p.memberId!, p.amount)
        // Charged against income: the opposite sign of the entry's income.
        if (income !== 0 && Math.sign(p.amount) === -Math.sign(income)) add(share, p.memberId!, p.amount)
      } else other += p.amount
    }
  }
  const largestFirst = <K extends string>(key: K, totals: Map<string, number>) =>
    [...totals].filter(([, amount]) => amount !== 0)
      .map(([name, amount]) => ({ [key]: name, amount }) as Record<K, string> & { amount: number })
      .sort((a, b) => b.amount - a.amount || cmp(a[key], b[key]))
  const moneyIn = largestFirst("source", sources)
  const spending = largestFirst("category", categories)
  const days = [...spentOn].filter(([, amount]) => amount !== 0).map(([date, amount]) => [dayNumber(date), amount] as const)
  const first = Math.min(...days.map(([d]) => d))
  const last = Math.max(...days.map(([d]) => d))
  const unit = days.length > 0 && last - first > 60 ? "week" : "day"
  const bucketOf = (day: number) => (unit === "week" ? mondayOf(day) : day)
  const step = unit === "week" ? 7 : 1
  const points: Array<{ from: string; amount: number }> = []
  if (days.length > 0) {
    for (let b = bucketOf(first); b <= bucketOf(last); b += step) {
      points.push({ from: dateOf(b), amount: days.filter(([d]) => bucketOf(d) === b).reduce((t, [, a]) => t + a, 0) })
    }
  }
  const sum = (rows: ReadonlyArray<{ amount: number }>) => rows.reduce((t, r) => t + r.amount, 0)
  return {
    entries: entries.length,
    moneyIn,
    spending,
    held: { bank, cash },
    owedByMembers: members,
    other,
    totals: { moneyIn: sum(moneyIn), spent: sum(spending), left: bank + cash },
    overTime: { unit, points },
    members: [...net.keys()]
      .map((memberId) => {
        const n = net.get(memberId) ?? 0
        const s = share.get(memberId) ?? 0
        return { memberId, paid: s - n, share: s, net: n }
      })
      .filter((m) => m.share !== 0 || m.net !== 0)
      .sort((a, b) => cmp(a.memberId, b.memberId)),
  }
}

// ---------------------------------------------------------------------------
// The commands

// `note` names which of a command's rules failed, when two fail with the
// same error, so the coverage check can ask for each. Callers do not see it.
type Fail = { readonly _tag: "fail"; readonly error: string; readonly reason?: string; readonly note?: string }
type Done = {
  readonly _tag: "done"
  readonly value: unknown
  readonly state: State
  readonly changes?: ReadonlyArray<RowChange>
  readonly selfApproved?: boolean
  // The log rows of the commands it ran nested (D76), after its own.
  readonly nested?: ReadonlyArray<LogRow>
}
const fail = (error: string, reason?: string): Fail => (reason === undefined ? { _tag: "fail", error } : { _tag: "fail", error, reason })
const done = (value: unknown, state: State, extra: Pick<Done, "changes" | "selfApproved" | "nested"> = {}): Done => ({
  _tag: "done",
  value,
  state,
  ...extra,
})

interface Context {
  readonly actor: Actor
  readonly user: string | null
  readonly fresh: Fresh
}

type Body<N extends CommandName> = (s: State, input: In<N>, ctx: Context) => Fail | Done

const ledgerExists = (s: State, id: string) => s.ledgers.some((l) => l.id === id)
const spaceExists = (s: State, id: string) => s.spaces.some((x) => x.id === id)

// D51: the person posting has their own member among the postings.
const selfApproved = (s: State, ledgerId: string, user: string | null, postings: ReadonlyArray<Posting>) => {
  const own = membersIn(s, spaceOf(s, ledgerId)).find((m) => m.userId === user && user !== null)
  return own !== undefined && postings.some((p) => p.memberId === own.id)
}

const withGrant = (s: State, grant: Grant): State =>
  s.grants.some((g) => g.spaceId === grant.spaceId && g.userId === grant.userId && g.role === grant.role)
    ? s
    : { ...s, grants: [...s.grants, grant] }

const replace = <T extends { readonly id: string }>(list: ReadonlyArray<T>, item: T): ReadonlyArray<T> =>
  list.map((x) => (x.id === item.id ? item : x))

const post = (s: State, ledgerId: string, user: string | null, fresh: Fresh, made: Omit<Entry, "id" | "ledgerId" | "seq" | "selfApproved" | "submitter">) => {
  const entry: Entry = {
    ...made,
    id: EntryId.make(fresh.entryId ?? "00000000-0000-0000-0000-000000000000"),
    ledgerId,
    seq: EntrySeq.make(entriesIn(s, ledgerId).length + 1),
    selfApproved: selfApproved(s, ledgerId, user, made.postings),
    submitter: user,
  }
  return done(entryView(entry), { ...s, entries: [...s.entries, entry] }, { selfApproved: entry.selfApproved })
}

// A pending draft of the ledger, or why there is none (D39).
const pendingDraft = (s: State, ledgerId: string, draftId: string): Draft | Fail => {
  const draft = s.drafts.find((d) => d.id === draftId && d.ledgerId === ledgerId)
  if (draft === undefined) return fail("NotFound")
  if (draft.status !== "pending") return fail("Conflict")
  return draft
}
const isFail = (x: unknown): x is Fail => (x as Fail)._tag === "fail"

const draftChanged = (d: Draft) => [{ table: "accounting.drafts", op: "UPDATE", rowId: d.id } as const]

const memberChanged = (m: Member) => [{ table: "members", op: "UPDATE", rowId: m.id } as const]

// D81: no two members of a space share an email, in any case of letters.
const emailTaken = (s: State, spaceId: string, email: string | null, except: string | null) =>
  email !== null &&
  membersIn(s, spaceId).some((m) => m.id !== except && m.email?.toLowerCase() === email.toLowerCase())

// D81: a new or changed unclaimed member with an email is linked at once to
// the person who signed in with it, unless they already have a member in the
// space. Linking writes its own row change.
const linkByEmail = (s: State, member: Member, changes: ReadonlyArray<RowChange>): Done => {
  const owner = member.email === null ? null : userWithEmail(member.email)
  if (owner === null || membersIn(s, member.spaceId).some((m) => m.userId === owner)) {
    return done(memberView(member), s, { changes })
  }
  const linked: Member = { ...member, userId: owner }
  return done(memberView(linked), { ...s, members: replace(s.members, linked) }, {
    changes: [...changes, ...memberChanged(member)],
  })
}

// Turns a module on in a space (D76): its row in space_modules, then its
// enable command, run nested as the same actor. Accounting's opens the
// space's books; the nested ledger.open is logged with the roles held
// before it ran.
const turnOn = (
  s: State,
  spaceId: string,
  module: string,
  { actor, user, fresh }: Context,
): { state: State; value: unknown; changes: ReadonlyArray<RowChange>; nested: ReadonlyArray<LogRow> } => {
  const on: State = { ...s, modules: [...s.modules, { spaceId, module }] }
  // A module with nothing to set up.
  if (module !== "accounting") return { state: on, value: null, changes: [], nested: [] }
  const ledger: Ledger = { id: fresh.ledgerId ?? "", spaceId }
  const opened: LogRow = {
    name: "ledger.open",
    module: "accounting",
    spaceId,
    actor,
    roles: user === null ? [] : rolesOf(on, user, spaceId),
    status: "succeeded",
    error: null,
    selfApproved: false,
    nested: true,
  }
  return {
    state: { ...on, ledgers: [...on.ledgers, ledger] },
    value: ledgerView(ledger),
    changes: [{ table: "accounting.ledgers", op: "INSERT", rowId: ledger.id }],
    nested: [opened],
  }
}

const bodies: { readonly [N in CommandName]: Body<N> } = {
  "space.create": (s, input, ctx) => {
    const { user, fresh } = ctx
    const wanted = [...new Set(input.modules ?? defaultModules)]
    if (wanted.some((m) => !knownModules.includes(m))) return fail("InvalidInput")
    const space: Space = { id: fresh.spaceId ?? "", kind: input.kind, slug: input.slug, name: input.name }
    const member: Member = {
      id: fresh.memberId ?? "",
      spaceId: space.id,
      handle: input.handle,
      displayName: input.displayName,
      email: null,
      userId: user,
    }
    let next = withGrant(
      { ...s, spaces: [...s.spaces, space], members: [...s.members, member] },
      { spaceId: space.id, userId: user ?? "", role: "owner" },
    )
    const modules: Record<string, unknown> = {}
    const changes: Array<RowChange> = [
      { table: "spaces", op: "INSERT", rowId: space.id },
      { table: "members", op: "INSERT", rowId: member.id },
      { table: "members", op: "UPDATE", rowId: member.id },
    ]
    const nested: Array<LogRow> = []
    for (const module of wanted) {
      const turned = turnOn(next, space.id, module, ctx)
      next = turned.state
      modules[module] = turned.value
      changes.push(...turned.changes)
      nested.push(...turned.nested)
    }
    return done({ space: spaceView(space), member: memberView(member), modules }, next, { changes, nested })
  },

  "module.enable": (s, input, ctx) => {
    if (!knownModules.includes(input.module)) return fail("InvalidInput")
    if (!spaceExists(s, input.spaceId)) return fail("NotFound")
    // Turning a module on twice is a Conflict, not a second set of books.
    if (modulesOn(s, input.spaceId).includes(input.module)) return fail("Conflict")
    const turned = turnOn(s, input.spaceId, input.module, ctx)
    return done({ [input.module]: turned.value }, turned.state, { changes: turned.changes, nested: turned.nested })
  },

  // Run directly, only in a space that has turned accounting on (step), where
  // the books are open already: module.enable and space.create run it.
  "ledger.open": (s, input, { fresh }) => {
    if (!spaceExists(s, input.spaceId)) return fail("NotFound")
    // A space keeps one set of books.
    if (ledgerOf(s, input.spaceId) !== undefined) return fail("Conflict")
    const ledger: Ledger = { id: fresh.ledgerId ?? "", spaceId: input.spaceId }
    return done(ledgerView(ledger), { ...s, ledgers: [...s.ledgers, ledger] }, {
      changes: [{ table: "accounting.ledgers", op: "INSERT", rowId: ledger.id }],
    })
  },

  "member.add": (s, input, { fresh }) => {
    if (membersIn(s, input.spaceId).some((m) => m.handle === input.handle)) return fail("Conflict")
    if (emailTaken(s, input.spaceId, input.email, null)) return fail("Conflict")
    if (!spaceExists(s, input.spaceId)) return fail("NotFound")
    const member: Member = { ...input, id: fresh.memberId ?? "", userId: null }
    return linkByEmail({ ...s, members: [...s.members, member] }, member, [
      { table: "members", op: "INSERT", rowId: member.id },
    ])
  },

  "member.update": (s, input) => {
    const member = membersIn(s, input.spaceId).find((m) => m.id === input.memberId)
    if (member === undefined) return fail("NotFound")
    // A member who has joined keeps their email (D81).
    if (member.userId !== null) return fail("Conflict")
    if (emailTaken(s, input.spaceId, input.email, member.id)) return fail("Conflict")
    const updated: Member = { ...member, email: input.email }
    // An UPDATE that changes nothing writes no row change.
    const changed = input.email !== member.email
    return linkByEmail({ ...s, members: replace(s.members, updated) }, updated, changed ? memberChanged(member) : [])
  },

  "member.link": (s, input, { user }) => {
    const member = membersIn(s, input.spaceId).find((m) => m.id === input.memberId)
    if (member === undefined) return fail("NotFound")
    // Only the person who proved the member's email may take it (D81).
    if (member.email === null || userWithEmail(member.email) !== user) return fail("Forbidden")
    if (member.userId === user) return done(memberView(member), s)
    if (member.userId !== null) return fail("Conflict")
    if (membersIn(s, input.spaceId).some((m) => m.userId === user)) return fail("Conflict")
    const linked: Member = { ...member, userId: user }
    return done(memberView(linked), { ...s, members: replace(s.members, linked) }, { changes: memberChanged(member) })
  },

  "member.list": (s, input) =>
    done([...membersIn(s, input.spaceId)].sort((a, b) => cmp(a.handle, b.handle)).map(memberView), s),

  "role.grant": (s, input) => done(null, withGrant(s, { spaceId: input.spaceId, userId: input.userId, role: input.role })),

  "role.revoke": (s, input) => {
    // D46: a space always keeps an owner.
    const others = s.grants.filter((g) =>
      g.spaceId === input.spaceId && g.role === "owner" && g.userId !== input.userId
    )
    if (input.role === "owner" && others.length === 0) return fail("Conflict")
    return done(null, {
      ...s,
      grants: s.grants.filter((g) =>
        !(g.spaceId === input.spaceId && g.userId === input.userId && g.role === input.role)
      ),
    })
  },

  // D82: exactly one of owner, admin and participant, for a member who has
  // joined. Their member keeps them a participant.
  "role.set": (s, input) => {
    const member = membersIn(s, input.spaceId).find((m) => m.id === input.memberId)
    if (member === undefined) return fail("NotFound")
    const user = member.userId
    if (user === null) return input.role === "participant" ? done(null, s) : { ...fail("Conflict"), note: "not joined" }
    const owners = s.grants.filter((g) => g.spaceId === input.spaceId && g.role === "owner").map((g) => g.userId)
    // D46: a space always keeps an owner.
    if (input.role !== "owner" && owners.every((u) => u === user)) {
      return { ...fail("Conflict"), note: "last owner" }
    }
    const kept = s.grants.filter((g) =>
      !(g.spaceId === input.spaceId && g.userId === user && (g.role === "owner" || g.role === "admin"))
    )
    const next = { ...s, grants: kept }
    return done(null, input.role === "participant" ? next : withGrant(next, { spaceId: input.spaceId, userId: user, role: input.role }))
  },

  // The users with a role of their own, by id, with their roles in the
  // order owner, admin, participant.
  "role.list": (s, input) => {
    const grants = s.grants.filter((g) => g.spaceId === input.spaceId)
    const users = [...new Set(grants.map((g) => g.userId))].sort(cmp)
    const order = ["owner", "admin", "participant"] as const
    return done(
      users.map((userId) => ({
        userId,
        roles: order.filter((role) => grants.some((g) => g.userId === userId && g.role === role)),
      })),
      s,
    )
  },

  "entry.record": (s, input, { user, fresh }) => {
    // Every member the form names is a member of this ledger's space, by
    // that handle.
    const handleOf = new Map(membersIn(s, spaceOf(s, input.ledgerId)).map((m) => [m.id, m.handle]))
    if (membersOf(input.form).some((ref) => handleOf.get(ref.id) !== ref.handle)) return fail("InvalidEntry")
    const built = buildEntry(input.form)
    if (Result.isFailure(built)) return fail(built.failure._tag)
    if (!ledgerExists(s, input.ledgerId)) return fail("NotFound")
    return post(s, input.ledgerId, user, fresh, { ...built.success })
  },

  "entry.reverse": (s, input, { user, fresh }) => {
    const original = entriesIn(s, input.ledgerId).find((e) => e.id === input.entryId)
    if (original === undefined) return fail("NotFound")
    const made = reverse(
      original,
      new ReversalInput({ date: original.date, reason: input.reason, source: "manual", sourceRef: null }),
    )
    if (Result.isFailure(made)) return fail(made.failure._tag)
    if (s.entries.some((e) => e.reversesId === original.id)) return fail("Conflict")
    // A reversal has the parties of the entry it reverses, so the same D51 rule holds.
    return post(s, input.ledgerId, user, fresh, { ...made.success })
  },

  "entry.list": (s, input) =>
    done(
      entriesIn(s, input.ledgerId)
        .filter((e) => e.seq > (input.afterSeq ?? 0))
        .slice(0, input.limit ?? Infinity)
        .map(entryView),
      s,
    ),

  "balances.get": (s, input) => {
    const entries = entriesIn(s, input.ledgerId)
    const settlements = suggestSettlements(memberBalances(entries)).transfers
    return done(
      {
        accounts: [...accountBalances(entries)].map(([account, amount]) => ({ account, amount }))
          .sort((a, b) => cmp(a.account, b.account)),
        members: memberAccountBalances(entries),
        settlements: settlements.map((t) => ({ from: t.from, to: t.to, amount: t.amount })),
      },
      s,
    )
  },

  "ledger.insights": (s, input) => done(insightsOf(entriesIn(s, input.ledgerId)), s),

  "ledger.export": (s, input) => {
    const space = s.spaces.find((x) => x.id === spaceOf(s, input.ledgerId))
    if (space === undefined) return fail("NotFound")
    return done({ journal: exportJournal(entriesIn(s, input.ledgerId), { header: [space.name] }) }, s)
  },

  "invite.create": (s, input, { fresh }) => {
    if (input.kind === "member" && input.memberId === null) return fail("InvalidInput")
    if (input.kind === "admin" && input.email === null) return fail("InvalidInput")
    // Open join links are off (D48, D49).
    if (input.kind === "open") return fail("InvalidInput")
    if (!spaceExists(s, input.spaceId)) return fail("NotFound")
    if (input.memberId !== null && !membersIn(s, input.spaceId).some((m) => m.id === input.memberId)) {
      return fail("NotFound")
    }
    const invite: Invite = {
      id: fresh.inviteId ?? "",
      spaceId: input.spaceId,
      kind: input.kind,
      memberId: input.memberId,
      email: input.email,
      token: fresh.token ?? "",
      expiresAt: s.now + inviteLifetime[input.kind],
      revoked: false,
      claimedBy: null,
    }
    return done({ inviteId: invite.id, token: invite.token }, { ...s, invites: [...s.invites, invite] }, {
      changes: [{ table: "invites", op: "INSERT", rowId: invite.id }],
    })
  },

  "invite.claim": (s, input, { user }) => {
    const userId = user ?? ""
    const invite = s.invites.find((i) => i.token === input.token)
    if (invite === undefined) return fail("InviteUnusable", "unknown")
    if (invite.revoked) return fail("InviteUnusable", "revoked")
    if (invite.claimedBy !== null) return fail("InviteUnusable", "claimed")
    if (invite.expiresAt <= s.now) return fail("InviteUnusable", "expired")
    // D48: an invite bound to an email is only for the person with that
    // address, in any case of letters.
    if (invite.email !== null && invite.email.toLowerCase() !== emailOf(userId).toLowerCase()) {
      return fail("Forbidden")
    }
    const result = { spaceId: invite.spaceId, memberId: invite.kind === "member" ? invite.memberId : null }
    switch (invite.kind) {
      // Many people use an open link, so it is never marked claimed.
      case "open":
        return done(result, withGrant(s, { spaceId: invite.spaceId, userId, role: "participant" }))
      case "admin": {
        const claimed = { ...s, invites: replace(s.invites, { ...invite, claimedBy: userId }) }
        return done(result, withGrant(claimed, { spaceId: invite.spaceId, userId, role: "admin" }), {
          changes: [{ table: "invites", op: "UPDATE", rowId: invite.id }],
        })
      }
      case "member": {
        const member = s.members.find((m) => m.id === invite.memberId)!
        // One member per user in each space (D50), and one user per member.
        if (member.userId !== null && member.userId !== userId) return fail("Conflict")
        if (membersIn(s, invite.spaceId).some((m) => m.userId === userId && m.id !== member.id)) {
          return fail("Conflict")
        }
        const linked = member.userId === null
        return done(
          result,
          {
            ...s,
            invites: replace(s.invites, { ...invite, claimedBy: userId }),
            members: replace(s.members, { ...member, userId }),
          },
          {
            changes: [
              { table: "invites", op: "UPDATE", rowId: invite.id },
              ...(linked ? [{ table: "members", op: "UPDATE", rowId: member.id } as const] : []),
            ],
          },
        )
      }
    }
  },

  "invite.revoke": (s, input) => {
    const invite = s.invites.find((i) => i.id === input.inviteId && i.spaceId === input.spaceId)
    if (invite === undefined) return fail("NotFound")
    if (invite.claimedBy !== null) return fail("Conflict")
    // Revoking twice is the same as once.
    if (invite.revoked) return done(null, s)
    return done(null, { ...s, invites: replace(s.invites, { ...invite, revoked: true }) }, {
      changes: [{ table: "invites", op: "UPDATE", rowId: invite.id }],
    })
  },

  "command.history": (s, input) =>
    done(
      s.log.filter((row) => row.spaceId === input.spaceId).reverse().slice(0, input.limit ?? 100).map(logView),
      s,
    ),

  "import.create": (s, input, { user, fresh }) => {
    // The extractor drafts for a person (D39); a job uploads nothing.
    if (user === null) return fail("Unauthenticated")
    if (!ledgerExists(s, input.ledgerId)) return fail("NotFound")
    const bytes = contentBytes(input.content)
    // Only a PDF or a spreadsheet (D80); dispatch refuses it before anything else.
    const kind = fileKindOf({ ...input, bytes })
    if (kind === undefined) return fail("InvalidInput")
    const sha256 = sha256Of(bytes)
    // The same file once per ledger, unless its import failed: then it may
    // be uploaded again.
    if (s.imports.some((i) => i.ledgerId === input.ledgerId && i.sha256 === sha256 && i.status !== "failed")) {
      return fail("Conflict")
    }
    const made: Import = {
      id: fresh.importId ?? "",
      ledgerId: input.ledgerId,
      filename: input.filename.trim(),
      kind,
      sha256,
      uploadedBy: user,
      status: "pending",
      error: null,
      droppedRows: 0,
    }
    return done(importView(made), { ...s, imports: [...s.imports, made] }, {
      changes: [{ table: "accounting.imports", op: "INSERT", rowId: made.id }],
    })
  },

  "import.list": (s, input) => done(byId(s.imports.filter((i) => i.ledgerId === input.ledgerId)).map(importView), s),

  "import.finish": (s, input, { fresh }) => {
    const spaceId = spaceOf(s, input.ledgerId)
    if (spaceId === undefined) return fail("NotFound")
    const pending = s.imports.find((i) => i.id === input.importId && i.ledgerId === input.ledgerId)
    if (pending === undefined) return fail("NotFound")
    if (pending.status !== "pending") return fail("Conflict")
    const outcome = input.outcome
    const finished: Import = outcome._tag === "Extracted"
      ? { ...pending, status: "ready", droppedRows: outcome.dropped }
      : { ...pending, status: "failed", error: outcome.error }
    const members = membersIn(s, spaceId) as ReadonlyArray<DomainMember>
    const drafts: ReadonlyArray<Draft> = outcome._tag === "Failed" ? [] : outcome.rows.map((row, i) => ({
      id: fresh.draftIds?.[i] ?? "",
      ledgerId: input.ledgerId,
      importId: pending.id,
      status: "pending",
      version: 1,
      fields: suggestFields(row, members, pending.uploadedBy as never),
      counterparty: row.counterparty.trim(),
      confidence: row.confidence,
      entryId: null,
    }))
    return done(
      { import: importView(finished), drafts: drafts.map(draftView) },
      { ...s, imports: replace(s.imports, finished), drafts: [...s.drafts, ...drafts] },
      {
        changes: [
          { table: "accounting.imports", op: "UPDATE", rowId: finished.id },
          ...drafts.map((d) => ({ table: "accounting.drafts", op: "INSERT", rowId: d.id }) as const),
        ],
      },
    )
  },

  "draft.list": (s, input) =>
    done(
      byId(s.drafts.filter((d) =>
        d.ledgerId === input.ledgerId && (input.importId === undefined || d.importId === input.importId)
      )).map(draftView),
      s,
    ),

  "draft.edit": (s, input) => {
    const draft = pendingDraft(s, input.ledgerId, input.draftId)
    if (isFail(draft)) return draft
    if (draft.version !== input.version) return fail("StaleVersion")
    const edited: Draft = { ...draft, fields: input.fields, version: draft.version + 1 }
    return done(draftView(edited), { ...s, drafts: replace(s.drafts, edited) }, { changes: draftChanged(edited) })
  },

  "draft.accept": (s, input, { user, fresh }) => {
    const draft = pendingDraft(s, input.ledgerId, input.draftId)
    if (isFail(draft)) return draft
    const form = formOfDraft(draft as never, membersIn(s, spaceOf(s, input.ledgerId)) as ReadonlyArray<DomainMember>)
    if (typeof form === "string") return fail("InvalidEntry")
    const built = buildEntry(form)
    if (Result.isFailure(built)) return fail(built.failure._tag)
    const posted = post(s, input.ledgerId, user, fresh, { ...built.success })
    const entry = posted.state.entries.at(-1)!
    const accepted: Draft = { ...draft, status: "approved", version: draft.version + 1, entryId: entry.id }
    return done(
      { draft: draftView(accepted), entry: posted.value },
      { ...posted.state, drafts: replace(posted.state.drafts, accepted) },
      { changes: draftChanged(accepted), selfApproved: entry.selfApproved },
    )
  },

  "draft.discard": (s, input) => {
    const draft = pendingDraft(s, input.ledgerId, input.draftId)
    if (isFail(draft)) return draft
    const discarded: Draft = { ...draft, status: "rejected", version: draft.version + 1 }
    return done(draftView(discarded), { ...s, drafts: replace(s.drafts, discarded) }, { changes: draftChanged(discarded) })
  },
}

// ---------------------------------------------------------------------------
// One step

// The space or the ledger the input names. A money command acts in its
// ledger's space; one whose ledger does not exist, in none.
const inputTarget = (call: Call) => call.input as { readonly spaceId?: string; readonly ledgerId?: string }
const inputSpace = (s: State, call: Call): string | null => {
  if (rules[call.name].space === "result") return null
  const { spaceId, ledgerId } = inputTarget(call)
  return spaceId ?? (ledgerId === undefined ? null : spaceOf(s, ledgerId) ?? null)
}

// The space a successful command names in its result.
const resultSpace = (call: Call, value: unknown): string | null =>
  call.name === "space.create"
    ? (value as { readonly space: { readonly id: string } }).space.id
    : call.name === "invite.claim"
    ? (value as { readonly spaceId: string }).spaceId
    : null

// Runs one command in the model: permission first, then the command's own
// rules. A write command leaves one log row, whether it succeeded or not.
export const step = (s: State, call: Call, fresh: Fresh): Step => {
  const user = userOf(call.actor)
  const spaceId = inputSpace(s, call)
  const { spaceId: namedSpace, ledgerId } = inputTarget(call)
  const entryId = call.name === "entry.reverse" ? (call.input as In<"entry.reverse">).entryId : undefined
  const refused = refusal(s, call.name, call.actor, {
    ...(namedSpace === undefined ? {} : { spaceId: namedSpace }),
    ...(ledgerId === undefined ? {} : { ledgerId }),
    ...(entryId === undefined ? {} : { entryId }),
  })
  const body = bodies[call.name] as Body<CommandName>
  // D76: a module's write command in a space that has not turned the module
  // on is Forbidden, after the permission check.
  const module = rules[call.name].module
  const moduleOff = module !== null && isWrite(call.name) && spaceId !== null && !modulesOn(s, spaceId).includes(module)
  const result: Fail | Done = refused !== undefined
    ? fail(refused)
    : moduleOff
    ? fail("Forbidden")
    : body(s, call.input as never, { actor: call.actor, user, fresh })
  const after = result._tag === "done" ? result.state : s
  // A space known only from the result is logged with the roles the
  // command left the person with there (D50).
  const fromResult = rules[call.name].space === "result"
  const logSpace = !fromResult ? spaceId : result._tag === "done" ? resultSpace(call, result.value) : null
  const row: LogRow | undefined = isWrite(call.name)
    ? {
      name: call.name,
      module: rules[call.name].module,
      spaceId: logSpace,
      actor: call.actor,
      // D50: the roles held when the command ran.
      roles: user !== null && logSpace !== null ? rolesOf(fromResult ? after : s, user, logSpace) : [],
      status: result._tag === "done" ? "succeeded" : "failed",
      error: result._tag === "done" ? null : result.error,
      selfApproved: result._tag === "done" ? result.selfApproved ?? false : false,
      nested: false,
    }
    : undefined
  const nested = result._tag === "done" ? result.nested ?? [] : []
  return {
    outcome: result._tag === "done"
      ? { _tag: "ok", value: result.value }
      : result.reason === undefined
      ? { _tag: "error", error: result.error }
      : { _tag: "error", error: result.error, reason: result.reason },
    allowed: refused === undefined,
    state: row === undefined ? after : { ...after, log: [...after.log, row, ...nested] },
    changes: result._tag === "done" ? result.changes ?? [] : [],
    ...(result._tag === "fail" && result.note !== undefined ? { note: result.note } : {}),
  }
}

// Time passes: invites expire.
export const advance = (s: State, ms: number): State => ({ ...s, now: s.now + ms })
