import { AccountingObj, AccountingRelations, AccountingTuples } from "@egre/accounting"
import {
  Authz,
  conditionalRelationsOf,
  CoreRelations,
  ensureModel,
  ensureStore,
  FgaConfig,
  loadModel,
  modelFromDsl,
  OpenFga,
  readModFile,
  relationsInFile,
  sameModel,
} from "@egre/authz"
import { OpenFgaTest } from "@egre/authz/testing"
import { assert, layer } from "@effect/vitest"
import { DateTime, Effect, Layer, Option } from "effect"
import { TestClock } from "effect/testing"
import { Grantee, Obj, Tuples } from "@egre/authz"
import { entries, ledgers, members, spaces, users } from "./fixtures.ts"

// Type-level guards: the typed API rejects what the model does not allow.
// Never called; `pnpm typecheck` checks it.
export const rejectedByTypes = (authz: Authz["Service"]) => [
  // @ts-expect-error an entry has no can_record_money
  authz.check(users.ravi, "can_record_money", AccountingObj.entry(entries.coorgHomestay)),
  // @ts-expect-error a ledger has no can_void
  authz.require(users.ravi, "can_void", AccountingObj.ledger(ledgers.coorg)),
  // @ts-expect-error a ledger has no can_manage_roles: its space has
  authz.check(users.ravi, "can_manage_roles", AccountingObj.ledger(ledgers.coorg)),
  // @ts-expect-error owners and admins must be users, not members
  Tuples.role(spaces.coorg, "admin", Grantee.member(members.coorgLena)),
  // @ts-expect-error a member id is not a ledger id
  AccountingObj.ledger(members.coorgLena),
  // @ts-expect-error a ledger id is not a space id
  Obj.space(ledgers.coorg),
  // @ts-expect-error a space id is not a ledger id: roles are given on spaces
  Tuples.role(ledgers.coorg, "participant", Grantee.user(users.ravi)),
  // A participant may be a member.
  Tuples.role(spaces.coorg, "participant", Grantee.member(members.coorgLena)),
]

layer(OpenFgaTest.container, { timeout: "2 minutes" })("the OpenFGA harness", (it) => {
  it.effect("gives each test its own store", () =>
    Effect.gen(function* () {
      const a = yield* Effect.scoped(Effect.gen(function* () {
        const authz = yield* Authz
        yield* authz.grantRole(spaces.coorg, "participant", { _tag: "user", userId: users.ravi })
        assert.isTrue(yield* authz.check(users.ravi, "participant", Obj.space(spaces.coorg)))
        return authz.storeId
      }).pipe(Effect.provide(OpenFgaTest.store)))
      const b = yield* Effect.scoped(Effect.gen(function* () {
        const authz = yield* Authz
        assert.isFalse(yield* authz.check(users.ravi, "participant", Obj.space(spaces.coorg)))
        return authz.storeId
      }).pipe(Effect.provide(OpenFgaTest.store)))
      assert.notStrictEqual(a, b)
    }))

  it.effect("writes the model only when it changed", () =>
    Effect.gen(function* () {
      const fga = yield* OpenFga
      const storeId = yield* fga.createStore("egre-test-ensure")
      const first = yield* ensureModel(storeId)
      const second = yield* ensureModel(storeId)
      assert.strictEqual(first, second)
      const stored = yield* fga.latestModel(storeId)
      assert.isTrue(Option.isSome(stored))
      if (Option.isSome(stored)) assert.isTrue(yield* sameModel(stored.value.model, yield* loadModel()))
      // A different model gets a new id.
      const other = yield* modelFromDsl("model\n  schema 1.1\ntype user\n")
      const otherId = yield* fga.writeModel(storeId, other)
      const third = yield* ensureModel(storeId)
      assert.notStrictEqual(third, otherId)
      assert.notStrictEqual(third, first)
      yield* fga.deleteStore(storeId)
    }))

  it.effect("ensureStore creates the named store once, then finds it", () =>
    Effect.gen(function* () {
      const fga = yield* OpenFga
      const name = `egre-ensure-${Date.now()}`
      assert.isTrue(Option.isNone(yield* fga.findStore(name)))
      const created = yield* ensureStore(name)
      const found = yield* ensureStore(name)
      assert.strictEqual(found, created)
      assert.deepStrictEqual(yield* fga.findStore(name), Option.some(created))
      yield* fga.deleteStore(created)
    }))

  it.effect("the application layer reads its store and model from FgaConfig", () =>
    Effect.gen(function* () {
      const fga = yield* OpenFga
      const storeId = yield* fga.createStore("egre-test-config")
      const config = (modelId: Option.Option<string>) =>
        Layer.succeed(FgaConfig, { apiUrl: fga.apiUrl, apiToken: Option.none(), storeId: Option.some(storeId), modelId })
      const useIt = Effect.gen(function* () {
        const authz = yield* Authz
        yield* authz.grantRole(spaces.coorg, "owner", Grantee.user(users.tara))
        assert.isTrue(yield* authz.check(users.tara, "can_close", Obj.space(spaces.coorg)))
        return authz.modelId
      })
      // Without a model id the layer writes the model; with one it uses it.
      const written = yield* useIt.pipe(Effect.provide(Authz.layerNoDeps.pipe(Layer.provide(config(Option.none())))))
      const reused = yield* useIt.pipe(Effect.provide(Authz.layerNoDeps.pipe(Layer.provide(config(Option.none())))))
      const given = yield* useIt.pipe(Effect.provide(Authz.layerNoDeps.pipe(Layer.provide(config(Option.some(written))))))
      assert.strictEqual(reused, written)
      assert.strictEqual(given, written)
      yield* fga.deleteStore(storeId)
    }))

  it.effect("relation lists in TypeScript match their model files, one list per file", () =>
    Effect.gen(function* () {
      const { files } = yield* readModFile()
      const sorted = (table: Record<string, ReadonlyArray<string>>) =>
        Object.fromEntries(Object.entries(table).map(([k, v]) => [k, [...v].sort()]))
      const fromTs: Record<string, Record<string, ReadonlyArray<string>>> = {
        "packages/authz/core.fga": CoreRelations,
        "modules/accounting/accounting.fga": AccountingRelations,
      }
      assert.deepStrictEqual(files.map((f) => f.name), Object.keys(fromTs))
      for (const file of files) {
        assert.deepStrictEqual(sorted(fromTs[file.name] ?? {}), sorted(yield* relationsInFile(file)), file.name)
      }
      // The combined model has every relation of every file.
      const model = yield* loadModel()
      const fromModel = Object.fromEntries(
        model.type_definitions.map((t) => {
          const def = t as { type: string; relations?: Record<string, unknown> | null }
          return [def.type, Object.keys(def.relations ?? {}).sort()]
        }),
      )
      const merged: Record<string, Array<string>> = {}
      for (const table of Object.values(fromTs)) {
        for (const [type, relations] of Object.entries(table)) merged[type] = [...(merged[type] ?? []), ...relations]
      }
      assert.deepStrictEqual(sorted(merged), fromModel)
    }))

  it.effect("the relations that take a condition in TypeScript match the model", () =>
    Effect.gen(function* () {
      const model = yield* loadModel()
      type Metadata = { relations?: Record<string, { directly_related_user_types?: Array<{ condition?: string }> }> }
      const fromModel = Object.fromEntries(
        model.type_definitions.flatMap((t) => {
          const def = t as { type: string; metadata?: Metadata | null }
          const conditional = Object.entries(def.metadata?.relations ?? {})
            .filter(([, r]) => (r.directly_related_user_types ?? []).some((u) => (u.condition ?? "") !== ""))
            .map(([name]) => name)
            .sort()
          return conditional.length === 0 ? [] : [[def.type, conditional]]
        }),
      )
      // The app reads them from the model; only accounting's auditor has one.
      assert.deepStrictEqual(Object.fromEntries(conditionalRelationsOf(model)), fromModel)
      assert.deepStrictEqual(fromModel, { ledger: ["auditor"] })
    }))

  it.layer(Authz.layerTest, { buildPerTest: true })((it) => {
    it.effect("writes and deletes are idempotent, and large changes go in pieces", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        // A space and its ledger link both ways (D74).
        const tuples = AccountingTuples.ledgerInSpace(ledgers.coorg, spaces.coorg)
        yield* authz.write(tuples)
        yield* authz.write(tuples)
        assert.lengthOf([
          ...(yield* authz.read({ object: `space:${spaces.coorg}` })),
          ...(yield* authz.read({ object: `ledger:${ledgers.coorg}` })),
        ], 2)
        yield* authz.delete(tuples)
        yield* authz.delete(tuples)
        assert.lengthOf([
          ...(yield* authz.read({ object: `space:${spaces.coorg}` })),
          ...(yield* authz.read({ object: `ledger:${ledgers.coorg}` })),
        ], 0)

        yield* authz.write(AccountingTuples.ledgerInSpace(ledgers.flat, spaces.flat))
        const many = Array.from({ length: 250 }, (_, i) =>
          Tuples.role(spaces.flat, "participant", { _tag: "user", userId: `p${i}` as typeof users.bob }),
        ).flat()
        yield* authz.write(many)
        assert.lengthOf(yield* authz.read({ object: `space:${spaces.flat}` }), 251)
        assert.isTrue(yield* authz.check(`p249` as typeof users.bob, "can_submit_expense", AccountingObj.ledger(ledgers.flat)))
      }))

    it.effect("a write replaces a stored condition, and a key both deleted and written ends written", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        const ledger = AccountingObj.ledger(ledgers.coorg)
        const until = (iso: string) => AccountingTuples.auditor(ledgers.coorg, users.sponsor, DateTime.makeUnsafe(iso))
        yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2027-03-01T00:00:00Z")))

        // The same end date twice: one tuple, as written.
        yield* authz.write(until("2027-02-01T00:00:00Z"))
        yield* authz.write(until("2027-02-01T00:00:00Z"))
        assert.deepStrictEqual(yield* authz.read({ object: `ledger:${ledgers.coorg}` }), until("2027-02-01T00:00:00Z"))
        assert.isFalse(yield* authz.check(users.sponsor, "auditor", ledger))

        // The end date removed: the auditor keeps access.
        yield* authz.write(AccountingTuples.auditor(ledgers.coorg, users.sponsor))
        assert.deepStrictEqual(yield* authz.read({ object: `ledger:${ledgers.coorg}` }), AccountingTuples.auditor(ledgers.coorg, users.sponsor))
        assert.isTrue(yield* authz.check(users.sponsor, "auditor", ledger))

        // A key in both deletes and writes ends written, at any size.
        const dev = AccountingTuples.ledgerRole(ledgers.coorg, "treasurer", Grantee.user(users.dev))
        yield* authz.apply({ deletes: dev, writes: dev })
        assert.isTrue(yield* authz.check(users.dev, "treasurer", ledger))
        const many = Array.from({ length: 150 }, (_, i) =>
          Tuples.role(spaces.flat, "participant", { _tag: "user", userId: `q${i}` as typeof users.bob })).flat()
        yield* authz.apply({ deletes: [...dev, ...many], writes: [...dev, ...many] })
        assert.isTrue(yield* authz.check(users.dev, "treasurer", ledger))
        assert.lengthOf(yield* authz.read({ object: `space:${spaces.flat}` }), 150)
      }))
  })
})
