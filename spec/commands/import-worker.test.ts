// AI import end to end through the real dispatcher (D9, D39): an upload
// commits, the worker reads it with the extractor in the background, and its
// rows become drafts written by an agent for the uploader. Failures leave
// the import failed with a reason a person can read.
import {
  draftList,
  ExtractionFailed,
  Extractor,
  importCreate,
  importList,
  Imports,
  ImportWorker,
  PdfContent,
} from "@egre/accounting"
import { statementPdf } from "@egre/accounting/testing"
import { defaultModules, modules } from "@egre/api"
import { Dispatcher, roleRevoke } from "@egre/commands"
import { commandsTestLayer, commandsTestServers } from "@egre/commands/testing"
import type { Actor, LedgerId } from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { ConfigProvider, Effect, Layer } from "effect"
import { asha, commandLogRows, count, createRetreat, grant, meera } from "./fixtures.ts"

const upload = (ledgerId: LedgerId, marker = "", actor: Actor = asha) =>
  Effect.gen(function* () {
    const dispatcher = yield* Dispatcher
    const content = PdfContent.make(Buffer.from(statementPdf(marker)).toString("base64"))
    return yield* dispatcher.run(
      importCreate,
      { ledgerId, filename: "hdfc-january.pdf", contentType: "application/pdf", content },
      actor,
    )
  })

const imports = (ledgerId: LedgerId) =>
  Effect.gen(function* () {
    const dispatcher = yield* Dispatcher
    return yield* dispatcher.run(importList, { ledgerId }, asha)
  })

// One round of the worker, with this extractor.
const drainWith = <E>(extractor: Layer.Layer<Extractor, E>) =>
  Effect.gen(function* () {
    const worker = yield* ImportWorker
    return yield* worker.drain
  }).pipe(Effect.provide(ImportWorker.layer.pipe(Layer.provide(Layer.merge(Imports.layer, extractor)))))

layer(commandsTestServers)("AI import worker", (it) => {
  it.layer(commandsTestLayer(modules, { defaultModules }), { buildPerTest: true })((it) => {
    it.effect("an upload becomes drafts, written by an agent for the uploader, and nothing posts", () =>
      Effect.gen(function* () {
        const { ledger, member } = yield* createRetreat()
        const made = yield* upload(ledger.id)
        assert.strictEqual(made.status, "pending")

        assert.strictEqual(yield* drainWith(Extractor.layerTest), 1)
        // Nothing is left for the next round.
        assert.strictEqual(yield* drainWith(Extractor.layerTest), 0)

        const [ready] = yield* imports(ledger.id)
        assert.strictEqual(ready!.status, "ready")
        // The test extractor's fourth row does not decode.
        assert.strictEqual(ready!.droppedRows, 1)
        const dispatcher = yield* Dispatcher
        const drafts = yield* dispatcher.run(draftList, { ledgerId: ledger.id, importId: made.id }, asha)
        assert.deepStrictEqual(drafts.map((d) => [d.fields.description, d.fields.amount, d.confidence]), [
          ["Dinner at Rasoi", 240_000, 0.95],
          ["Homestay advance", 900_000, 0.9],
          ["Bus tickets", 120_000, 0.4],
        ])
        // No counterparty names a member: the uploader paid, split among everyone.
        for (const draft of drafts) {
          assert.strictEqual(draft.status, "pending")
          assert.strictEqual(draft.fields.payer, member.id)
          assert.deepStrictEqual(draft.fields.among, [member.id])
        }
        const [finished] = yield* commandLogRows("import.finish")
        assert.deepStrictEqual(finished!.actor, { _tag: "agent", agentId: "egre-import", onBehalfOf: asha.userId })
        assert.strictEqual(finished!.status, "succeeded")
        assert.strictEqual(yield* count("accounting.entries"), 0)
      }))

    it.effect("runs by itself in the background after the upload commits", () =>
      Effect.gen(function* () {
        const { ledger } = yield* createRetreat()
        yield* upload(ledger.id)
        yield* Layer.build(
          ImportWorker.layerBackground.pipe(
            Layer.provide(ImportWorker.layer),
            Layer.provide(Layer.merge(Imports.layer, Extractor.layerTest)),
          ),
        )
        // The first round runs at once. Wait for it in real time: the test's
        // clock does not move by itself.
        let status = "pending"
        for (let tries = 0; status === "pending" && tries < 200; tries++) {
          yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 50)))
          status = (yield* imports(ledger.id))[0]!.status
        }
        assert.strictEqual(status, "ready")
        assert.strictEqual(yield* count("accounting.drafts"), 3)
      }))

    it.effect("a file the extractor cannot read fails with its reason, and has no drafts", () =>
      Effect.gen(function* () {
        const { ledger } = yield* createRetreat()
        yield* upload(ledger.id, "egre-test-fail")
        yield* drainWith(Extractor.layerTest)
        const [failed] = yield* imports(ledger.id)
        assert.strictEqual(failed!.status, "failed")
        assert.strictEqual(failed!.error, "The test extractor could not read this file.")
        assert.strictEqual(yield* count("accounting.drafts"), 0)
      }))

    it.effect("without ANTHROPIC_API_KEY, imports fail with 'AI import is not set up'", () =>
      Effect.gen(function* () {
        const { ledger } = yield* createRetreat()
        yield* upload(ledger.id)
        const noKey = Extractor.layer.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({}))))
        yield* drainWith(noKey)
        const [failed] = yield* imports(ledger.id)
        assert.strictEqual(failed!.status, "failed")
        assert.strictEqual(failed!.error, "AI import is not set up")
      }))

    it.effect("an extractor that breaks fails the import, and the next one is read", () =>
      Effect.gen(function* () {
        const { ledger } = yield* createRetreat()
        yield* upload(ledger.id, "first")
        yield* upload(ledger.id, "second")
        let calls = 0
        const flaky = Layer.succeed(Extractor, Extractor.of({
          extract: () => {
            calls += 1
            return calls === 1 ? Effect.die(new Error("boom")) : Effect.fail(new ExtractionFailed({ message: "Unreadable" }))
          },
        }))
        assert.strictEqual(yield* drainWith(flaky), 2)
        const listed = yield* imports(ledger.id)
        assert.deepStrictEqual(listed.map((i) => [i.status, i.error]), [
          ["failed", "Unreadable"],
          ["failed", "AI import failed unexpectedly. Upload the file again."],
        ])
      }))

    it.effect("if the uploader may no longer import, a job records the import as failed", () =>
      Effect.gen(function* () {
        const { space, ledger } = yield* createRetreat()
        yield* grant(space.id, meera, "admin")
        const made = yield* upload(ledger.id, "", meera)
        const dispatcher = yield* Dispatcher
        yield* dispatcher.run(roleRevoke, { spaceId: space.id, userId: meera.userId, role: "admin" }, asha)
        yield* drainWith(Extractor.layerTest)
        const [failed] = yield* imports(ledger.id)
        assert.strictEqual(failed!.id, made.id)
        assert.strictEqual(failed!.status, "failed")
        assert.strictEqual(failed!.error, "The person who uploaded this file may no longer import.")
        const logged = yield* commandLogRows("import.finish")
        assert.deepStrictEqual(logged.map((r) => [r.actor._tag, r.status]), [["agent", "failed"], ["system", "succeeded"]])
        assert.strictEqual(yield* count("accounting.drafts"), 0)
      }))
  })
})
