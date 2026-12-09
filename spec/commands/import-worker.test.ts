// AI import end to end through the real dispatcher (D9, D39): an upload
// commits, the worker reads it with the extractor in the background, and its
// rows become drafts written by an agent for the uploader. Failures leave
// the import failed with a reason a person can read.
import {
  draftList,
  ExtractionFailed,
  Extractor,
  type ExtractorFile,
  importCreate,
  importList,
  Imports,
  ImportWorker,
  ImportContent,
} from "@egre/accounting"
import { statementPdf, statementWorkbook, workbookFile } from "@egre/accounting/testing"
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
    const content = ImportContent.make(Buffer.from(statementPdf(marker)).toString("base64"))
    return yield* dispatcher.run(
      importCreate,
      { ledgerId, filename: "hdfc-january.pdf", contentType: "application/pdf", content },
      actor,
    )
  })

// A spreadsheet, as the web app uploads it.
const uploadSheet = (ledgerId: LedgerId, filename: string, bytes: Uint8Array) =>
  Effect.gen(function* () {
    const dispatcher = yield* Dispatcher
    const content = ImportContent.make(Buffer.from(bytes).toString("base64"))
    return yield* dispatcher.run(importCreate, { ledgerId, filename, content }, asha)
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

    it.effect("a spreadsheet becomes drafts too: the extractor reads its sheets as text (D80)", () =>
      Effect.gen(function* () {
        const { ledger } = yield* createRetreat()
        const made = yield* uploadSheet(ledger.id, "hdfc-january.xls", statementWorkbook("", "biff8"))
        assert.strictEqual(made.kind, "xls")
        const read: Array<ExtractorFile> = []
        const recording = Layer.succeed(Extractor, Extractor.of({
          extract: (file) => {
            read.push(file)
            return Effect.succeed([])
          },
        }))
        assert.strictEqual(yield* drainWith(recording), 1)
        assert.deepStrictEqual(read, [{
          kind: "spreadsheet",
          filename: "hdfc-january.xls",
          text: [
            "# Sheet: Statement",
            "HDFC Bank - Account statement - Coorg retreat",
            "Date,Narration,Withdrawal Amt.,Deposit Amt.",
            "2026-01-10,RASOI RESTAURANT MADIKERI,2400",
            "2026-01-11,COORG HOMESTAYS ADVANCE,9000",
            "2026-01-12,KSRTC BUS TICKETS,1200",
            "",
          ].join("\n"),
        }])

        // With the test extractor, an .xlsx ends with its drafts.
        const xlsx = yield* uploadSheet(ledger.id, "hdfc-february.xlsx", statementWorkbook("february"))
        assert.strictEqual(yield* drainWith(Extractor.layerTest), 1)
        const listed = yield* imports(ledger.id)
        assert.deepStrictEqual(listed.map((i) => [i.kind, i.status]), [["xlsx", "ready"], ["xls", "ready"]])
        const dispatcher = yield* Dispatcher
        const drafts = yield* dispatcher.run(draftList, { ledgerId: ledger.id, importId: xlsx.id }, asha)
        assert.deepStrictEqual(drafts.map((d) => d.fields.description), ["Dinner at Rasoi", "Homestay advance", "Bus tickets"])
        assert.strictEqual(yield* count("accounting.entries"), 0)
      }))

    it.effect("a spreadsheet that cannot be read, or is too big, fails with the reason and no drafts", () =>
      Effect.gen(function* () {
        const { ledger } = yield* createRetreat()
        // A broken .xlsx: a zip header and then nothing a zip has.
        yield* uploadSheet(ledger.id, "broken.xlsx", Buffer.from("PK\x03\x04 this is not a workbook", "latin1"))
        // More rows than AI import reads at once.
        const rows = Array.from({ length: 5_001 }, (_, i) => [`2026-01-01`, `Row ${i}`, i])
        yield* uploadSheet(ledger.id, "huge.xlsx", workbookFile({ Huge: rows }))
        // A sheet with nothing in it.
        yield* uploadSheet(ledger.id, "empty.csv", Buffer.from("\n\n,,\n"))
        // The test extractor would fail it; it never gets that far.
        assert.strictEqual(yield* drainWith(Extractor.layerTest), 3)
        const listed = yield* imports(ledger.id)
        assert.deepStrictEqual(listed.map((i) => [i.filename, i.status, i.error]), [
          ["empty.csv", "failed", "This spreadsheet has no data."],
          [
            "huge.xlsx",
            "failed",
            "This spreadsheet is too big: split it. Egre reads at most 5 sheets, 5,000 rows and 400 KB of text at a time.",
          ],
          ["broken.xlsx", "failed", "Egre could not read this spreadsheet. Save it again as .xlsx or .csv and upload that."],
        ])
        assert.strictEqual(yield* count("accounting.drafts"), 0)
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

    it.effect("without GEMINI_API_KEY, imports fail with 'AI import is not set up'", () =>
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
