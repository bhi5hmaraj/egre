// D26, D61: money is integer paise, and entry.record accepts any amount up to
// Number.MAX_SAFE_INTEGER. Two such payments are accepted, after which
// balances.get dies (a 500) for everyone, for good: the sum no longer decodes
// as Paise. Either the second entry is refused with a typed error, or the
// balances must still be readable.
//
// Fixed as the lead decided (decision 8): an amount, and a stored posting,
// is at most 10^12 paise either way, in the domain and in Postgres; and
// balances.get sums in bigint and fails typed when a total is beyond Paise.
// So the first payment of MAX_SAFE_INTEGER is already refused, as input,
// where this test first expected it to be accepted.
import { balancesGet, maxPostingPaise, Paise } from "@egre/accounting"
import { defaultModules, modules } from "@egre/api"
import { Dispatcher } from "@egre/commands"
import { commandsTestLayer, commandsTestServers } from "@egre/commands/testing"
import { assert, layer } from "@effect/vitest"
import { Cause, Effect, Exit, Option } from "effect"
import { SqlClient } from "effect/sql"
import { asha, createRetreat, header, payment, record, ref } from "../commands/fixtures.ts"
import { rawCommand, rawId } from "../guards/fixtures.ts"

const tagOf = <A, E>(exit: Exit.Exit<A, E>) =>
  Option.getOrUndefined(Exit.findErrorOption(exit)) as { readonly _tag?: string } | undefined

layer(commandsTestServers)("regression: accepted entries keep the balances readable", (it) => {
  it.layer(commandsTestLayer(modules, { defaultModules }), { buildPerTest: true })((it) => {
    it.effect("two payments of MAX_SAFE_INTEGER paise", () =>
      Effect.gen(function* () {
        const { ledger, member } = yield* createRetreat()
        const form = { ...payment(member, 1), amount: Paise.make(Number.MAX_SAFE_INTEGER) }
        const first = yield* record(ledger.id, form).pipe(Effect.exit)
        assert.isTrue(Exit.isFailure(first), "a payment of MAX_SAFE_INTEGER paise was accepted")
        if (Exit.isFailure(first)) assert.isFalse(Cause.hasDies(first.cause), "refused, but as a defect")
        assert.strictEqual(tagOf(first)?._tag, "InvalidInput")

        // The largest amount there is, twice: accepted, and the balances read.
        const largest = { ...payment(member, 1), amount: Paise.make(maxPostingPaise) }
        yield* record(ledger.id, largest)
        const second = yield* record(ledger.id, largest).pipe(Effect.exit)
        if (Exit.isFailure(second)) {
          assert.isFalse(Cause.hasDies(second.cause), "refused, but as a defect")
          return
        }
        const balances = yield* (yield* Dispatcher).run(balancesGet, { ledgerId: ledger.id }, asha).pipe(Effect.exit)
        console.log("second entry.record: Success; balances.get:", String(balances).slice(0, 300))
        assert.isTrue(Exit.isSuccess(balances), "the ledger's balances can no longer be read")
      }))

    it.effect("a charge that totals more than one posting may hold is refused as an entry, not a defect", () =>
      Effect.gen(function* () {
        const { ledger, member } = yield* createRetreat()
        const other = yield* (yield* Dispatcher).dispatch(
          "member.add",
          { spaceId: ledger.spaceId, handle: "ravi", displayName: "Ravi", email: null },
          asha,
        )
        const line = (m: typeof member) => ({ member: ref(m), amount: Paise.make(maxPostingPaise) })
        const charge = yield* record(ledger.id, {
          _tag: "charge",
          ...header,
          lines: [line(member), line(other as typeof member)],
        }).pipe(Effect.exit)
        if (Exit.isFailure(charge)) assert.isFalse(Cause.hasDies(charge.cause), "refused, but as a defect")
        assert.strictEqual(tagOf(charge)?._tag, "InvalidEntry")
      }))

    it.effect("a total beyond Paise is a typed failure of balances.get, not a defect", () =>
      Effect.gen(function* () {
        const { ledger } = yield* createRetreat()
        const sql = yield* SqlClient.SqlClient
        // 9,008 entries of 10^12 paise each: Expenses:Food totals 9.008 * 10^15,
        // over Number.MAX_SAFE_INTEGER. Each entry balances and is allowed.
        const n = Math.ceil(Number.MAX_SAFE_INTEGER / maxPostingPaise) + 1
        yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* rawCommand(rawId())
            yield* sql`
              INSERT INTO accounting.entries (id, ledger_id, date, kind, payee, source)
              SELECT ('00000000-0000-7000-9000-' || lpad(to_hex(g), 12, '0'))::uuid, ${ledger.id}::uuid,
                     '2026-01-10', 'spend', 'Raw', 'manual'
              FROM generate_series(1, ${n}::int) g ORDER BY g`
            yield* sql`
              INSERT INTO accounting.postings (entry_id, ledger_id, position, account, amount)
              SELECT e.id, e.ledger_id, p.position, p.account, p.amount
              FROM accounting.entries e
              CROSS JOIN (VALUES (0, 'Expenses:Food', ${maxPostingPaise}::bigint),
                                 (1, 'Assets:Bank:main', ${-maxPostingPaise}::bigint)) p(position, account, amount)
              WHERE e.ledger_id = ${ledger.id}::uuid AND e.payee = 'Raw'`
          }),
        )
        const balances = yield* (yield* Dispatcher).run(balancesGet, { ledgerId: ledger.id }, asha).pipe(Effect.exit)
        if (Exit.isFailure(balances)) assert.isFalse(Cause.hasDies(balances.cause), "balances.get died")
        assert.strictEqual(tagOf(balances)?._tag, "Conflict")
      }))
  })
})
