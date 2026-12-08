// D76: spaces turn modules on. space.create turns on the app's default
// modules, so an event gets its books in one call; module.enable turns one on
// later. Each module sets itself up through its own command, run nested in
// the same transaction, as the same actor, with a log row that names its
// parent. A module's write commands are Forbidden in a space that has not
// turned it on.
import {
  AccountingObj,
  accountingModule,
  BooksReader,
  Books,
  Ledger,
  Ledgers,
  ledgerOpen,
} from "@egre/accounting"
import { defaultModules, modules } from "@egre/api"
import { Authz } from "@egre/authz"
import { commandHistory, Dispatcher, type EgreModule, moduleEnable, spaceCreate } from "@egre/commands"
import { commandsTestLayer, commandsTestServers } from "@egre/commands/testing"
import { Handle, LedgerId, ModuleId, Slug, type SpaceId } from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { SqlClient } from "effect/sql"
import {
  agentFor,
  asha,
  commandLogRows,
  count,
  createRetreat,
  frontedSpend,
  grant,
  meera,
  ravi,
  record,
  system,
  unsentOutboxRows,
} from "./fixtures.ts"

// An event created by Asha, with the modules named, or the app's defaults.
const createEvent = (modules?: ReadonlyArray<string>, slug = "coorg") =>
  Effect.gen(function* () {
    const dispatcher = yield* Dispatcher
    return yield* dispatcher.run(
      spaceCreate,
      {
        kind: "event",
        slug: Slug.make(slug),
        name: "Coorg retreat",
        handle: Handle.make("asha"),
        displayName: "Asha",
        ...(modules === undefined ? {} : { modules: modules.map((m) => ModuleId.make(m)) }),
      },
      asha,
    )
  })

const decodeLedger = (value: unknown) => Schema.decodeUnknownEffect(Ledger)(value).pipe(Effect.orDie)

// The modules a space has turned on, as egre_app reads them.
const modulesOf = (spaceId: SpaceId) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{ module: string }>`SELECT module FROM space_modules WHERE space_id = ${spaceId}`
    return rows.map((row) => row.module)
  }).pipe(Effect.orDie)

const ledgersOf = (spaceId: SpaceId) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    return yield* sql<{ id: string }>`SELECT id FROM accounting.ledgers WHERE space_id = ${spaceId}`
  }).pipe(Effect.orDie)

layer(commandsTestServers)("spaces turn modules on", (it) => {
  it.layer(commandsTestLayer(modules, { defaultModules }), { buildPerTest: true })((it) => {
    it.effect("space.create with the app's defaults opens the books in the same call, and money can be recorded", () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(defaultModules, ["accounting"])
        const created = yield* createEvent()
        assert.deepStrictEqual(Object.keys(created.modules), ["accounting"])
        const ledger = yield* decodeLedger(created.modules["accounting"])
        assert.strictEqual(ledger.spaceId, created.space.id)
        assert.deepStrictEqual(yield* modulesOf(created.space.id), ["accounting"])
        assert.deepStrictEqual((yield* ledgersOf(created.space.id)).map((l) => l.id), [ledger.id])
        // Asha keeps the books of the event she made, at once.
        const authz = yield* Authz
        assert.isTrue(yield* authz.check(asha.userId, "can_record_money", AccountingObj.ledger(ledger.id)))
        const entry = yield* record(ledger.id, frontedSpend(created.member, 1200))
        assert.strictEqual(entry.seq, 1)
        assert.strictEqual(entry.ledgerId, ledger.id)
        // The outbox is drained: the parent drains its nested command's tuples.
        assert.strictEqual(yield* unsentOutboxRows, 0)
      }))

    it.effect("space.create with modules: [] opens no books, and money commands are refused", () =>
      Effect.gen(function* () {
        const created = yield* createEvent([])
        assert.deepStrictEqual(created.modules, {})
        assert.deepStrictEqual(yield* modulesOf(created.space.id), [])
        assert.lengthOf(yield* ledgersOf(created.space.id), 0)
        const dispatcher = yield* Dispatcher
        // ledger.open is accounting's: Forbidden while accounting is off, even
        // for the owner (D76).
        const open = yield* dispatcher.run(ledgerOpen, { spaceId: created.space.id }, asha).pipe(Effect.flip)
        assert.strictEqual(open._tag, "Forbidden")
        assert.lengthOf(yield* ledgersOf(created.space.id), 0)
        // There are no books to post to, as before modules could be turned on.
        const nowhere = LedgerId.make("00000000-0000-7000-8000-0000000000ff")
        const posted = yield* record(nowhere, frontedSpend(created.member, 100)).pipe(Effect.flip)
        assert.strictEqual(posted._tag, "Forbidden")
        assert.strictEqual(yield* count("accounting.entries"), 0)
      }))

    it.effect("module.enable turns accounting on later, for the owner only, and twice is a Conflict", () =>
      Effect.gen(function* () {
        const created = yield* createEvent([])
        const spaceId = created.space.id
        const dispatcher = yield* Dispatcher
        const input = { spaceId, module: ModuleId.make("accounting") }
        // An admin manages the event but does not choose its modules; a
        // stranger has no part in it; an agent never runs admin commands (D39).
        yield* grant(spaceId, meera, "admin")
        for (const actor of [meera, ravi, agentFor("asha")]) {
          const refused = yield* dispatcher.run(moduleEnable, input, actor).pipe(Effect.flip)
          assert.strictEqual(refused._tag, "Forbidden")
        }
        assert.deepStrictEqual(yield* modulesOf(spaceId), [])

        const enabled = yield* dispatcher.run(moduleEnable, input, asha)
        assert.deepStrictEqual(Object.keys(enabled), ["accounting"])
        const ledger = yield* decodeLedger(enabled["accounting"])
        assert.strictEqual(ledger.spaceId, spaceId)
        assert.deepStrictEqual(yield* modulesOf(spaceId), ["accounting"])
        const entry = yield* record(ledger.id, frontedSpend(created.member, 700))
        assert.strictEqual(entry.ledgerId, ledger.id)
        // Meera, an admin, keeps the books now that they exist (D46).
        yield* record(ledger.id, frontedSpend(created.member, 300), meera)

        // Twice: a Conflict, and still one set of books.
        const again = yield* dispatcher.run(moduleEnable, input, asha).pipe(Effect.flip)
        assert.strictEqual(again._tag, "Conflict")
        assert.deepStrictEqual((yield* ledgersOf(spaceId)).map((l) => l.id), [ledger.id])
        // ledger.open, run directly, opens no second set either.
        const open = yield* dispatcher.run(ledgerOpen, { spaceId }, asha).pipe(Effect.flip)
        assert.strictEqual(open._tag, "Conflict")
        // A system job may turn a module on: it is trusted with every check.
        const other = yield* createEvent([], "hampi")
        const bySystem = yield* dispatcher.run(moduleEnable, { ...input, spaceId: other.space.id }, system)
        assert.strictEqual((yield* decodeLedger(bySystem["accounting"])).spaceId, other.space.id)
      }))

    it.effect("an unknown module is InvalidInput, and leaves nothing behind", () =>
      Effect.gen(function* () {
        const spacesBefore = yield* count("spaces")
        const created = yield* createEvent(["accounting", "chores"]).pipe(Effect.flip)
        assert.strictEqual(created._tag, "InvalidInput")
        assert.strictEqual(yield* count("spaces"), spacesBefore)
        assert.strictEqual(yield* count("space_modules"), 0)
        assert.strictEqual(yield* count("accounting.ledgers"), 0)
        const { space } = yield* createEvent([])
        const dispatcher = yield* Dispatcher
        const enabled = yield* dispatcher
          .run(moduleEnable, { spaceId: space.id, module: ModuleId.make("chores") }, asha)
          .pipe(Effect.flip)
        assert.strictEqual(enabled._tag, "InvalidInput")
        assert.deepStrictEqual(yield* modulesOf(space.id), [])
      }))

    it.effect("the command log has the parent and the nested command, in one transaction; history shows both", () =>
      Effect.gen(function* () {
        const { space, ledger } = yield* createRetreat()
        const rows = yield* commandLogRows()
        assert.deepStrictEqual(rows.map((r) => r.name), ["space.create", "ledger.open"])
        const [parent, nested] = rows as [Record<string, any>, Record<string, any>]
        assert.isNull(parent.parentId)
        assert.strictEqual(nested.parentId, parent.id)
        assert.strictEqual(nested.module, "accounting")
        assert.strictEqual(nested.spaceId, space.id)
        assert.strictEqual(nested.status, "succeeded")
        // The same actor, with the roles the space gave them before its books
        // opened; the parent lists the roles it left them with (D50).
        assert.deepStrictEqual(nested.actor, parent.actor)
        assert.deepStrictEqual(nested.roles, ["owner", "organizer", "participant"])
        assert.deepStrictEqual(parent.roles, ["owner", "organizer", "treasurer", "participant"])
        assert.deepStrictEqual(nested.input, { spaceId: space.id })
        assert.strictEqual(nested.result.id, ledger.id)
        assert.strictEqual(parent.result.modules.accounting.id, ledger.id)
        const sql = yield* SqlClient.SqlClient
        const txids = yield* sql<{ txid: string }>`SELECT DISTINCT txid::text FROM command_log`
        assert.lengthOf(txids, 1)
        // The ledger's row change is filed under the nested command (D40).
        const changes = yield* sql<{ commandId: string }>`
          SELECT command_id FROM row_changes WHERE table_name = 'accounting.ledgers'`
        assert.deepStrictEqual(changes.map((c) => c.commandId), [nested.id])

        const dispatcher = yield* Dispatcher
        const history = yield* dispatcher.run(commandHistory, { spaceId: space.id }, asha)
        assert.deepStrictEqual(history.map((h) => [h.name, h.parentId]), [
          ["ledger.open", parent.id],
          ["space.create", null],
        ])
      }))
  })

  // A test layer that fails ledger.open after it has written its ledger: the
  // fault comes from inside the nested command.
  const failingLedgers = Layer.effect(
    Ledgers,
    Effect.gen(function* () {
      const real = yield* Ledgers
      return Ledgers.of({
        ...real,
        create: (spaceId) => Effect.andThen(real.create(spaceId), Effect.die("fault: the books did not open")),
      })
    }),
  ).pipe(Layer.provide(Ledgers.layer))
  const faultyAccounting: EgreModule = {
    ...accountingModule,
    layer: BooksReader.layer.pipe(Layer.provideMerge(Layer.merge(Books.layer, failingLedgers))),
  }

  it.layer(commandsTestLayer([faultyAccounting], { defaultModules }), { buildPerTest: true })((it) => {
    it.effect("if the nested enable fails, nothing is left behind: no space, no module row, no books", () =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(createEvent())
        assert.isTrue(exit._tag === "Failure")
        assert.strictEqual(yield* count("spaces"), 0)
        assert.strictEqual(yield* count("members"), 0)
        assert.strictEqual(yield* count("space_modules"), 0)
        assert.strictEqual(yield* count("accounting.ledgers"), 0)
        assert.strictEqual(yield* count("row_changes"), 0)
        assert.strictEqual(yield* count("authz_outbox"), 0)
        // Only the attempt is logged: space.create failed, and no nested row
        // survives it.
        const rows = yield* commandLogRows()
        assert.deepStrictEqual(rows.map((r) => [r.name, r.status]), [["space.create", "failed"]])
        assert.strictEqual(rows[0]!.error._tag, "Defect")
        assert.isNull(rows[0]!.spaceId)
      }))
  })
})
