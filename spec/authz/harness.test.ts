import { Authz, ensureModel, FgaConfig, loadModel, modelFromDsl, OpenFga, Relations, sameModel } from "@egre/authz"
import { OpenFgaTest } from "@egre/authz/testing"
import { assert, layer } from "@effect/vitest"
import { Effect, Layer, Option } from "effect"
import { Grantee, Obj, Tuples } from "@egre/authz"
import { entries, ledgers, members, users } from "./fixtures.ts"

// Type-level guards: the typed API rejects what the model does not allow.
// Never called; `pnpm typecheck` checks it.
export const rejectedByTypes = (authz: Authz["Service"]) => [
  // @ts-expect-error an entry has no can_record_money
  authz.check(users.ravi, "can_record_money", Obj.entry(entries.coorgHomestay)),
  // @ts-expect-error a ledger has no can_void
  authz.require(users.ravi, "can_void", Obj.ledger(ledgers.coorg)),
  // @ts-expect-error owners and admins must be users, not members
  Tuples.role(ledgers.coorg, "admin", Grantee.member(members.coorgLena)),
  // @ts-expect-error a member id is not a ledger id
  Obj.ledger(members.coorgLena),
  // A participant may be a member.
  Tuples.role(ledgers.coorg, "participant", Grantee.member(members.coorgLena)),
]

layer(OpenFgaTest.container, { timeout: "2 minutes" })("the OpenFGA harness", (it) => {
  it.effect("gives each test its own store", () =>
    Effect.gen(function* () {
      const a = yield* Effect.scoped(Effect.gen(function* () {
        const authz = yield* Authz
        yield* authz.grantRole(ledgers.coorg, "participant", { _tag: "user", userId: users.ravi })
        assert.isTrue(yield* authz.check(users.ravi, "participant", Obj.ledger(ledgers.coorg)))
        return authz.storeId
      }).pipe(Effect.provide(OpenFgaTest.store)))
      const b = yield* Effect.scoped(Effect.gen(function* () {
        const authz = yield* Authz
        assert.isFalse(yield* authz.check(users.ravi, "participant", Obj.ledger(ledgers.coorg)))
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

  it.effect("the application layer reads its store and model from FgaConfig", () =>
    Effect.gen(function* () {
      const fga = yield* OpenFga
      const storeId = yield* fga.createStore("egre-test-config")
      const config = (modelId: Option.Option<string>) =>
        Layer.succeed(FgaConfig, { apiUrl: fga.apiUrl, apiToken: Option.none(), storeId, modelId })
      const useIt = Effect.gen(function* () {
        const authz = yield* Authz
        yield* authz.grantRole(ledgers.coorg, "owner", Grantee.user(users.tara))
        assert.isTrue(yield* authz.check(users.tara, "can_close", Obj.ledger(ledgers.coorg)))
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

  it.effect("relation lists in TypeScript match authz/model.fga", () =>
    Effect.gen(function* () {
      const model = yield* loadModel()
      const fromModel = Object.fromEntries(
        model.type_definitions.map((t) => {
          const def = t as { type: string; relations?: Record<string, unknown> | null }
          return [def.type, Object.keys(def.relations ?? {}).sort()]
        }),
      )
      const fromTs = Object.fromEntries(Object.entries(Relations).map(([k, v]) => [k, [...v].sort()]))
      assert.deepStrictEqual(fromTs, fromModel)
    }))

  it.layer(Authz.layerTest, { buildPerTest: true })((it) => {
    it.effect("writes and deletes are idempotent, and large changes go in pieces", () =>
      Effect.gen(function* () {
        const authz = yield* Authz
        const tuples = Tuples.role(ledgers.coorg, "admin", { _tag: "user", userId: users.dev })
        yield* authz.write(tuples)
        yield* authz.write(tuples)
        assert.lengthOf(yield* authz.read({ object: `ledger:${ledgers.coorg}` }), 2)
        yield* authz.delete(tuples)
        yield* authz.delete(tuples)
        assert.lengthOf(yield* authz.read({ object: `ledger:${ledgers.coorg}` }), 0)

        const many = Array.from({ length: 250 }, (_, i) =>
          Tuples.role(ledgers.flat, "participant", { _tag: "user", userId: `p${i}` as typeof users.bob }),
        ).flat()
        yield* authz.write(many)
        assert.lengthOf(yield* authz.read({ object: `ledger:${ledgers.flat}` }), 250)
        assert.isTrue(yield* authz.check(`p249` as typeof users.bob, "can_submit_expense", Obj.ledger(ledgers.flat)))
      }))
  })
})
