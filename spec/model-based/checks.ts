// The checks after every step (docs/testing.md, "Checks after every step").
// They read what Egre holds, as egre_app and through OpenFGA, and compare it
// with the model, or check an invariant that holds whatever the model says.
import { AccountingObj, accountingRoles } from "@egre/accounting"
import { Authz, heldRolesWith, Obj } from "@egre/authz"
import type { EntryId, LedgerId, SpaceId, UserId } from "@egre/domain"
import { assert } from "@effect/vitest"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"
import { type Call, cmp, entryView, ledgerView, logView, memberView, spaceView, type Step } from "../model/model.ts"
import { entryRelations, isWrite, ledgerRelations, rolesOf, spaceRelations } from "../model/permissions.ts"
import { entriesIn, ledgerOf, spaceOf, type State, userOf } from "../model/state.ts"
import { people } from "./generators.ts"

type Json = any

const same = (actual: unknown, expected: unknown, what: string) => assert.deepStrictEqual(actual, expected, what)

// Everything the checks read from the database, in one round trip.
const snapshot = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<{ readonly state: Json }>`
    SELECT json_build_object(
      'log', (SELECT coalesce(json_agg(json_build_object(
          'id', id, 'name', name, 'module', module, 'spaceId', space_id, 'actor', actor, 'roles', roles, 'status', status,
          'error', error ->> '_tag', 'selfApproved', self_approved, 'nested', parent_id IS NOT NULL)
          ORDER BY recorded_at, id), '[]')
        FROM command_log),
      'spaceModules', (SELECT coalesce(json_agg(json_build_object(
          'spaceId', space_id, 'module', module) ORDER BY space_id, module), '[]')
        FROM space_modules),
      'spaces', (SELECT coalesce(json_agg(json_build_object(
          'id', id, 'kind', kind, 'slug', slug, 'name', name, 'status', status) ORDER BY id), '[]')
        FROM spaces),
      'ledgers', (SELECT coalesce(json_agg(json_build_object(
          'id', id, 'spaceId', space_id, 'currency', currency, 'status', status) ORDER BY id), '[]')
        FROM accounting.ledgers),
      'members', (SELECT coalesce(json_agg(json_build_object(
          'id', id, 'spaceId', space_id, 'handle', handle, 'displayName', display_name, 'email', email,
          'userId', user_id) ORDER BY id), '[]')
        FROM members),
      'entries', (SELECT coalesce(json_agg(json_build_object(
          'id', e.id, 'ledgerId', e.ledger_id, 'seq', e.seq, 'date', e.date::text, 'kind', e.kind,
          'payee', e.payee, 'memo', e.memo,
          'postings', (SELECT json_agg(json_build_object('account', p.account, 'amount', p.amount,
              'memberId', p.member_id) ORDER BY p.position) FROM accounting.postings p WHERE p.entry_id = e.id),
          'reversesId', e.reverses_id, 'reason', e.reason, 'source', e.source, 'sourceRef', e.source_ref,
          'selfApproved', e.self_approved) ORDER BY e.ledger_id, e.seq), '[]')
        FROM accounting.entries e),
      'balances', (SELECT coalesce(json_agg(json_build_object(
          'ledgerId', ledger_id, 'account', account, 'amount', amount) ORDER BY ledger_id, account), '[]')
        FROM (SELECT ledger_id, account, sum(amount) AS amount FROM accounting.postings
              GROUP BY ledger_id, account HAVING sum(amount) <> 0) b),
      'invites', (SELECT coalesce(json_agg(json_build_object(
          'id', id, 'spaceId', space_id, 'kind', kind, 'memberId', member_id, 'email', email,
          'expiresAt', expires_at, 'revoked', revoked_at IS NOT NULL, 'claimedBy', claimed_by) ORDER BY id), '[]')
        FROM invites),
      'imports', (SELECT coalesce(json_agg(json_build_object(
          'id', id, 'ledgerId', ledger_id, 'filename', filename, 'kind', kind, 'sha256', sha256, 'uploadedBy', uploaded_by,
          'status', status, 'error', error, 'droppedRows', dropped_rows) ORDER BY id), '[]')
        FROM accounting.imports),
      'drafts', (SELECT coalesce(json_agg(json_build_object(
          'id', id, 'ledgerId', ledger_id, 'importId', import_id, 'status', status, 'version', version,
          'fields', payload->'fields', 'counterparty', payload->>'counterparty',
          'confidence', payload->'confidence', 'entryId', entry_id) ORDER BY id), '[]')
        FROM accounting.drafts),
      -- The row changes of the last command a caller ran, and of the
      -- commands it ran nested (D76).
      'lastChanges', (SELECT coalesce(json_agg(json_build_object(
          'table', table_name, 'op', op, 'rowId', row_id) ORDER BY id), '[]')
        FROM row_changes WHERE command_id IN (
          SELECT c.id FROM command_log c, (SELECT id FROM command_log WHERE parent_id IS NULL
            ORDER BY recorded_at DESC, id DESC LIMIT 1) last
          WHERE c.id = last.id OR c.parent_id = last.id)),
      'broken', json_build_object(
        -- D3, D45: every entry balances, and entry numbers have no gaps.
        'unbalancedEntries', (SELECT count(*) FROM (SELECT entry_id FROM accounting.postings GROUP BY entry_id
          HAVING sum(amount) <> 0) x),
        'numberGaps', (SELECT count(*) FROM (SELECT ledger_id FROM accounting.entries GROUP BY ledger_id
          HAVING min(seq) <> 1 OR max(seq) <> count(*) OR count(DISTINCT seq) <> count(*)) x),
        -- D40: every row change belongs to a successful command.
        'strayRowChanges', (SELECT count(*) FROM row_changes rc LEFT JOIN command_log c ON c.id = rc.command_id
          WHERE c.id IS NULL OR c.status <> 'succeeded'),
        -- D39: an agent never posts or runs an admin command.
        'agentPostsOrAdmin', (SELECT count(*) FROM command_log WHERE actor_kind = 'agent'
          AND status = 'succeeded' AND effects && ARRAY['post', 'admin']),
        -- Every entry was posted by a logged, successful post command of a
        -- person or a job, with the same self-approval flag (D36, D51).
        'entriesWithoutTheirCommand', (SELECT count(*) FROM accounting.entries e LEFT JOIN command_log c ON c.id = e.command_id
          WHERE c.id IS NULL OR c.status <> 'succeeded' OR c.actor_kind = 'agent'
            OR NOT (c.effects && ARRAY['post']) OR c.self_approved <> e.self_approved),
        -- D31: dispatch waits for OpenFGA, so nothing is left in the outbox.
        'unsentPermissions', (SELECT count(*) FROM authz_outbox WHERE sent_at IS NULL),
        -- D76: a nested command ran in its parent's transaction.
        'nestedOutsideParent', (SELECT count(*) FROM command_log c JOIN command_log p ON p.id = c.parent_id
          WHERE c.txid <> p.txid)
      )
    ) AS state`
  return rows[0]!.state
}).pipe(Effect.orDie)

const noneBroken = {
  unbalancedEntries: 0,
  numberGaps: 0,
  strayRowChanges: 0,
  agentPostsOrAdmin: 0,
  entriesWithoutTheirCommand: 0,
  unsentPermissions: 0,
  nestedOutsideParent: 0,
}

// The database agrees with the model: the command log, the last command's
// row changes, spaces, ledgers, members, entries, balances, invites, imports
// and drafts.
const checkDatabase = (s: State, call: Call, changes: Step["changes"]) =>
  Effect.gen(function* () {
    const db = yield* snapshot
    same(db.broken, noneBroken, "the invariants")
    same(db.log.map(({ id: _, ...row }: Json) => row), s.log.map(logView), "the command log")
    if (isWrite(call.name)) same(db.lastChanges, changes, "the row changes of the command")
    const byId = <T extends { readonly id: string }>(list: ReadonlyArray<T>) => [...list].sort((a, b) => cmp(a.id, b.id))
    same(db.spaces, byId(s.spaces).map(spaceView), "the spaces")
    same(
      db.spaceModules,
      [...s.modules].sort((a, b) => cmp(a.spaceId, b.spaceId) || cmp(a.module, b.module)),
      "the modules each space turned on",
    )
    same(db.ledgers, byId(s.ledgers).map(ledgerView), "the ledgers")
    same(db.members, byId(s.members).map(memberView), "the members")
    same(
      db.entries,
      [...s.entries].sort((a, b) => cmp(a.ledgerId, b.ledgerId) || a.seq - b.seq).map(entryView),
      "the entries",
    )
    const balances = new Map<string, number>()
    for (const e of s.entries) {
      for (const p of e.postings) balances.set(`${e.ledgerId} ${p.account}`, (balances.get(`${e.ledgerId} ${p.account}`) ?? 0) + p.amount)
    }
    same(
      new Map(db.balances.map((b: Json) => [`${b.ledgerId} ${b.account}`, b.amount])),
      new Map([...balances].filter(([, amount]) => amount !== 0)),
      "the balances",
    )
    same(
      db.invites.map((i: Json) => ({ ...i, expiresAt: Date.parse(i.expiresAt) })),
      byId(s.invites).map(({ token: _, ...i }) => i),
      "the invites",
    )
    same(db.imports, byId(s.imports), "the imports")
    same(db.drafts, byId(s.drafts), "the drafts")
  })

// OpenFGA agrees with the model's reading of the permission model: on one
// space, its ledger if it has one, and one entry, for the step's actor and
// one other person in turn (D7, D47).
const ledgerChecks = [
  "can_view_expenses",
  "can_view_member_detail",
  "can_record_money",
  "can_export_full",
  "can_import_statement",
  "can_approve_expense",
] as const
const spaceChecks = [
  "can_manage_members",
  "can_manage_roles",
  "can_manage_modules",
  "can_view_members",
  "can_view_history",
] as const
const entryChecks = ["can_view", "can_reverse"] as const
const heldRoles = heldRolesWith(accountingRoles)

const checkPermissions = (s: State, users: ReadonlyArray<UserId>, spaceId?: string, entryId?: string) =>
  Effect.gen(function* () {
    const authz = yield* Authz
    const entry = s.entries.find((e) => e.id === entryId)
    const ledgerId = spaceId === undefined ? undefined : ledgerOf(s, spaceId)
    const checks = users.flatMap((user) => [
      ...(spaceId === undefined ? [] : [
        Effect.map(authz.roles(user, spaceId as SpaceId, heldRoles), (held) =>
          same(held, rolesOf(s, user, spaceId), `the roles of ${user} in ${spaceId}`)),
        ...spaceChecks.map((relation) =>
          Effect.map(authz.check(user, relation, Obj.space(spaceId as SpaceId)), (allowed) =>
            same(allowed, spaceRelations(s, user, spaceId)[relation], `${user} ${relation} on ${spaceId}`))
        ),
      ]),
      ...(ledgerId === undefined ? [] : ledgerChecks.map((relation) =>
        Effect.map(authz.check(user, relation, AccountingObj.ledger(ledgerId as LedgerId)), (allowed) =>
          same(allowed, ledgerRelations(s, user, ledgerId)[relation], `${user} ${relation} on ${ledgerId}`))
      )),
      ...(entry === undefined ? [] : entryChecks.map((relation) =>
        Effect.map(authz.check(user, relation, AccountingObj.entry(entry.id as EntryId)), (allowed) =>
          same(allowed, entryRelations(s, user, entry)[relation], `${user} ${relation} on entry ${entry.seq} of ${entry.ledgerId}`))
      )),
    ])
    yield* Effect.all(checks, { concurrency: "unbounded", discard: true })
  })

// Every check, after step number `index`.
export const checkStep = (index: number, call: Call, expected: Step) =>
  Effect.gen(function* () {
    const s = expected.state
    const input = call.input as { readonly spaceId?: string; readonly ledgerId?: string; readonly entryId?: string }
    // The space the input names, or its ledger's; else the newest space.
    const named = input.spaceId ?? (input.ledgerId === undefined ? undefined : spaceOf(s, input.ledgerId))
    const spaceId = s.spaces.some((x) => x.id === named) ? named : s.spaces.at(-1)?.id
    const ledgerId = spaceId === undefined ? undefined : ledgerOf(s, spaceId)
    const entryId = input.entryId ?? (ledgerId === undefined ? undefined : entriesIn(s, ledgerId).at(-1)?.id)
    const actor = userOf(call.actor)
    const other = people[index % people.length]!
    const users = actor === null || actor === other ? [other] : [actor as UserId, other]
    yield* checkDatabase(s, call, expected.changes)
    yield* checkPermissions(s, users, spaceId, entryId)
  }).pipe(Effect.orDie)
