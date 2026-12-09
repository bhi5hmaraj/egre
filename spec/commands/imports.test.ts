// AI import (D9, D39), command by command, through dispatch: a person
// uploads a PDF, the extractor (an agent for that person) turns its rows into
// drafts, and a person accepts, edits or discards each draft. Nothing posts
// without a person.
import {
  balancesGet,
  type DraftFields,
  draftAccept,
  draftDiscard,
  draftEdit,
  draftList,
  entryList,
  ExtractedRow,
  importCreate,
  importFinish,
  importList,
  type ImportOutcome,
  ImportContent,
} from "@egre/accounting"
import { statementWorkbook, workbookFile } from "@egre/accounting/testing"
import { defaultModules, modules } from "@egre/api"
import { Dispatcher } from "@egre/commands"
import { commandsTestLayer, commandsTestServers } from "@egre/commands/testing"
import { AgentActor, type Actor, type LedgerId, type Member, UserId } from "@egre/domain"
import { assert, layer } from "@effect/vitest"
import { Effect, Schema } from "effect"
import {
  addMember,
  agentFor,
  asha,
  commandLogRows,
  count,
  createRetreat,
  grant,
  meera,
  paise,
  ravi,
  stranger,
  system,
} from "./fixtures.ts"

// A tiny PDF: enough for the upload's checks; the test extractor never reads it.
const pdf = (text: string) =>
  ImportContent.make(Buffer.from(`%PDF-1.4\n% ${text}\n%%EOF\n`, "latin1").toString("base64"))

const row = (fields: Partial<Record<keyof ExtractedRow, unknown>>) =>
  Schema.decodeUnknownSync(ExtractedRow)({
    date: "2026-01-10",
    description: "Dinner at Rasoi",
    amount: 240_000,
    direction: "out",
    counterparty: "Rasoi",
    category: "Food",
    confidence: 0.9,
    ...fields,
  })

// The extractor runs as an agent for the person who uploaded (D39).
const extractor = (uploader: UserId) => new AgentActor({ agentId: "egre-import", onBehalfOf: uploader })

const upload = (ledgerId: LedgerId, text = "statement", actor: Actor = asha) =>
  Effect.gen(function* () {
    const dispatcher = yield* Dispatcher
    return yield* dispatcher.run(
      importCreate,
      { ledgerId, filename: " statement.pdf ", contentType: "application/pdf", content: pdf(text) },
      actor,
    )
  })

const finish = (ledgerId: LedgerId, importId: string, outcome: ImportOutcome, actor: Actor = extractor(asha.userId)) =>
  Effect.gen(function* () {
    const dispatcher = yield* Dispatcher
    return yield* dispatcher.run(importFinish, { ledgerId, importId: importId as never, outcome }, actor)
  })

// The retreat with Ravi and Meera as members, one import, and its drafts:
// dinner paid by Ravi (named), a homestay with no name (the uploader paid),
// and money in from no one we know.
const withDrafts = Effect.gen(function* () {
  const { space, ledger, member } = yield* createRetreat()
  const raviMember = yield* addMember(space.id, "ravi")
  const meeraMember = yield* addMember(space.id, "meera")
  const made = yield* upload(ledger.id)
  const finished = yield* finish(ledger.id, made.id, {
    _tag: "Extracted",
    rows: [
      row({ counterparty: "UPI/ravi/1234" }),
      row({ description: "Homestay advance", amount: 900_000, counterparty: "Coorg Homestays", category: "Accommodation" }),
      row({ description: "Refund", amount: 50_000, direction: "in", counterparty: "Swiggy", confidence: 0.3 }),
    ],
    dropped: 1,
  })
  return { space, ledger, ashaMember: member, raviMember, meeraMember, made, finished }
})

const accept = (ledgerId: LedgerId, draftId: string, actor: Actor = asha) =>
  Effect.gen(function* () {
    const dispatcher = yield* Dispatcher
    return yield* dispatcher.run(draftAccept, { ledgerId, draftId: draftId as never }, actor)
  })

const edit = (ledgerId: LedgerId, draftId: string, version: number, fields: DraftFields, actor: Actor = asha) =>
  Effect.gen(function* () {
    const dispatcher = yield* Dispatcher
    return yield* dispatcher.run(draftEdit, { ledgerId, draftId: draftId as never, version, fields }, actor)
  })

const ids = (members: ReadonlyArray<Member>) => members.map((m) => m.id).sort()

layer(commandsTestServers)("AI import commands", (it) => {
  it.layer(commandsTestLayer(modules, { defaultModules }), { buildPerTest: true })((it) => {
    it.effect("import.create stores the file once per event; the log does not keep it", () =>
      Effect.gen(function* () {
        const { ledger } = yield* createRetreat()
        const made = yield* upload(ledger.id)
        assert.strictEqual(made.filename, "statement.pdf")
        assert.strictEqual(made.status, "pending")
        assert.strictEqual(made.uploadedBy, asha.userId)
        assert.match(made.sha256, /^[0-9a-f]{64}$/)

        // The same file again in the same event is a Conflict; another file is fine.
        const again = yield* upload(ledger.id).pipe(Effect.flip)
        assert.strictEqual(again._tag, "Conflict")
        yield* upload(ledger.id, "another statement")
        // The same file in another event is fine.
        const hampi = yield* createRetreat(asha, "hampi")
        yield* upload(hampi.ledger.id)

        const dispatcher = yield* Dispatcher
        const listed = yield* dispatcher.run(importList, { ledgerId: ledger.id }, asha)
        assert.strictEqual(listed.length, 2)
        assert.strictEqual(listed[1]!.id, made.id)

        const [logged] = yield* commandLogRows("import.create")
        assert.notInclude(JSON.stringify(logged!.input), pdf("statement"))
        assert.strictEqual(logged!.input.filename, " statement.pdf ")
      }))

    it.effect("import.create and import.list are for organizers and treasurers", () =>
      Effect.gen(function* () {
        const { space, ledger } = yield* createRetreat()
        yield* grant(space.id, ravi, "participant")
        const refused = yield* upload(ledger.id, "statement", ravi).pipe(Effect.flip)
        assert.strictEqual(refused._tag, "Forbidden")
        const strangerRefused = yield* upload(ledger.id, "statement", stranger).pipe(Effect.flip)
        assert.strictEqual(strangerRefused._tag, "Forbidden")
        const dispatcher = yield* Dispatcher
        const listRefused = yield* dispatcher.run(importList, { ledgerId: ledger.id }, ravi).pipe(Effect.flip)
        assert.strictEqual(listRefused._tag, "Forbidden")
        // An admin is an organizer and a treasurer.
        yield* grant(space.id, meera, "admin")
        yield* upload(ledger.id, "meera's statement", meera)
        // An agent may upload for a person who may (draft, D39).
        yield* upload(ledger.id, "agent's statement", agentFor("asha"))
        // A job is no one: the drafts would have no person behind them.
        const job = yield* upload(ledger.id, "job's statement", system).pipe(Effect.flip)
        assert.strictEqual(job._tag, "Unauthenticated")
        assert.strictEqual(yield* count("accounting.imports"), 2)
      }))

    it.effect("import.create takes Excel and CSV files as well as PDFs, and records their kind (D80)", () =>
      Effect.gen(function* () {
        const { ledger } = yield* createRetreat()
        const dispatcher = yield* Dispatcher
        const create = (filename: string, bytes: Uint8Array, contentType?: string) =>
          dispatcher.run(
            importCreate,
            {
              ledgerId: ledger.id,
              filename,
              ...(contentType === undefined ? {} : { contentType }),
              content: ImportContent.make(Buffer.from(bytes).toString("base64")),
            },
            asha,
          )
        const xlsx = yield* create(
          "hdfc.xlsx",
          statementWorkbook(),
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        assert.strictEqual(xlsx.kind, "xlsx")
        assert.strictEqual(xlsx.status, "pending")
        // Browsers often send an .xls file as application/octet-stream: the
        // name and the bytes are enough.
        const xls = yield* create("hdfc.xls", statementWorkbook("", "biff8"), "application/octet-stream")
        assert.strictEqual(xls.kind, "xls")
        // Some banks' ".xls" is HTML.
        const html = yield* create("icici.xls", statementWorkbook("", "html"))
        assert.strictEqual(html.kind, "xls")
        const csv = yield* create("sbi.csv", statementWorkbook("", "csv"), "text/csv")
        assert.strictEqual(csv.kind, "csv")
        // With no name to go by, the media type says spreadsheet.
        const typed = yield* create("statement", workbookFile({ Jan: [["a", 1]] }), "application/vnd.ms-excel")
        assert.strictEqual(typed.kind, "xlsx")
        const pdfMade = yield* create("statement.pdf", Buffer.from(pdf("a pdf"), "base64"), "application/pdf")
        assert.strictEqual(pdfMade.kind, "pdf")
        // The same spreadsheet twice is a Conflict, as for a PDF.
        const again = yield* create("again.xlsx", statementWorkbook()).pipe(Effect.flip)
        assert.strictEqual(again._tag, "Conflict")
        assert.strictEqual(yield* count("accounting.imports"), 6)
      }))

    it.effect("import.create refuses a Word file, random bytes and plain text as InvalidInput", () =>
      Effect.gen(function* () {
        const { ledger } = yield* createRetreat()
        const dispatcher = yield* Dispatcher
        const create = (filename: string, bytes: Uint8Array, contentType?: string) =>
          dispatcher.run(
            importCreate,
            {
              ledgerId: ledger.id,
              filename,
              ...(contentType === undefined ? {} : { contentType }),
              content: ImportContent.make(Buffer.from(bytes).toString("base64")),
            },
            asha,
          ).pipe(Effect.flip)
        // A .docx is a zip, as an .xlsx is: its name and type say Word.
        const docx = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("word/document.xml")])
        const random = Uint8Array.from({ length: 512 }, (_, i) => (i * 7919 + 13) % 256)
        const refused = [
          yield* create("letter.docx", docx, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
          yield* create("letter.docx", statementWorkbook()),
          yield* create("statement.xlsx", random),
          yield* create("statement.xls", random, "application/vnd.ms-excel"),
          yield* create("notes.txt", Buffer.from("Date,Amount\n2026-01-10,100\n"), "text/plain"),
        ]
        for (const error of refused) assert.strictEqual(error._tag, "InvalidInput")
        // Invalid input is not logged, and nothing is stored.
        assert.strictEqual(yield* count("accounting.imports"), 0)
      }))

    it.effect("import.finish drafts one entry per row, with a suggested payer and split", () =>
      Effect.gen(function* () {
        const { ledger, ashaMember, raviMember, meeraMember, made, finished } = yield* withDrafts
        assert.strictEqual(finished.import.status, "ready")
        assert.strictEqual(finished.import.droppedRows, 1)
        assert.isNull(finished.import.error)
        const [dinner, homestay, refund] = finished.drafts
        assert.strictEqual(finished.drafts.length, 3)
        for (const draft of finished.drafts) {
          assert.strictEqual(draft.status, "pending")
          assert.strictEqual(draft.version, 1)
          assert.strictEqual(draft.importId, made.id)
          assert.isNull(draft.entryId)
        }
        // Money out: the member the counterparty names paid, else the uploader;
        // split among everyone.
        const everyone = ids([ashaMember, raviMember, meeraMember])
        assert.strictEqual(dinner!.fields.payer, raviMember.id)
        assert.deepStrictEqual([...dinner!.fields.among].sort(), everyone)
        assert.strictEqual(dinner!.counterparty, "UPI/ravi/1234")
        assert.strictEqual(homestay!.fields.payer, ashaMember.id)
        assert.strictEqual(homestay!.fields.amount, paise(9000))
        // Money in: from no member we know, received by the uploader.
        assert.isNull(refund!.fields.payer)
        assert.deepStrictEqual(refund!.fields.among, [])
        assert.strictEqual(refund!.fields.receivedBy, ashaMember.id)
        assert.strictEqual(refund!.confidence, 0.3)

        const dispatcher = yield* Dispatcher
        const listed = yield* dispatcher.run(draftList, { ledgerId: ledger.id, importId: made.id }, asha)
        assert.deepStrictEqual(listed.map((d) => d.id), finished.drafts.map((d) => d.id))
        // The drafts were written by the agent; nothing was posted.
        const [logged] = yield* commandLogRows("import.finish")
        assert.strictEqual(logged!.actor._tag, "agent")
        assert.strictEqual(yield* count("accounting.entries"), 0)

        // An import finishes once.
        const again = yield* finish(ledger.id, made.id, { _tag: "Failed", error: "late" }).pipe(Effect.flip)
        assert.strictEqual(again._tag, "Conflict")
      }))

    it.effect("a failed import says why, and has no drafts", () =>
      Effect.gen(function* () {
        const { ledger } = yield* createRetreat()
        const made = yield* upload(ledger.id)
        const failed = yield* finish(ledger.id, made.id, { _tag: "Failed", error: "AI import is not set up" })
        assert.strictEqual(failed.import.status, "failed")
        assert.strictEqual(failed.import.error, "AI import is not set up")
        assert.deepStrictEqual(failed.drafts, [])
        assert.strictEqual(yield* count("accounting.drafts"), 0)
        // The same file again is a new import: a failed one does not block it.
        const retried = yield* upload(ledger.id)
        assert.notStrictEqual(retried.id, made.id)
        assert.strictEqual(retried.status, "pending")
        // While that one is pending, the file counts as imported.
        const again = yield* upload(ledger.id).pipe(Effect.flip)
        assert.strictEqual(again._tag, "Conflict")
        // An import of another event, or none, is NotFound.
        const hampi = yield* createRetreat(asha, "hampi")
        const elsewhere = yield* finish(hampi.ledger.id, made.id, { _tag: "Failed", error: "x" }).pipe(Effect.flip)
        assert.strictEqual(elsewhere._tag, "NotFound")
        // An agent for a participant may not finish it.
        const { space } = yield* createRetreat(asha, "wayanad")
        yield* grant(space.id, ravi, "participant")
        const other = yield* createRetreat(asha, "kabini")
        const pending = yield* upload(other.ledger.id)
        const refused = yield* finish(other.ledger.id, pending.id, { _tag: "Failed", error: "x" }, extractor(ravi.userId))
          .pipe(Effect.flip)
        assert.strictEqual(refused._tag, "Forbidden")
      }))

    it.effect("draft.edit changes the fields at the version read", () =>
      Effect.gen(function* () {
        const { space, ledger, raviMember, meeraMember, finished } = yield* withDrafts
        const dinner = finished.drafts[0]!
        const fields = {
          ...dinner.fields,
          description: "Dinner at Rasoi, Madikeri",
          amount: paise(2500),
          payer: meeraMember.id,
          among: [raviMember.id, meeraMember.id],
        }
        const edited = yield* edit(ledger.id, dinner.id, 1, fields)
        assert.strictEqual(edited.version, 2)
        assert.deepStrictEqual(edited.fields, fields)
        assert.strictEqual(edited.counterparty, dinner.counterparty)
        assert.strictEqual(edited.confidence, dinner.confidence)

        const stale = yield* edit(ledger.id, dinner.id, 1, fields).pipe(Effect.flip)
        assert.strictEqual(stale._tag, "StaleVersion")
        yield* grant(space.id, ravi, "participant")
        const refused = yield* edit(ledger.id, dinner.id, 2, fields, ravi).pipe(Effect.flip)
        assert.strictEqual(refused._tag, "Forbidden")
        const strangerRefused = yield* edit(ledger.id, dinner.id, 2, fields, stranger).pipe(Effect.flip)
        assert.strictEqual(strangerRefused._tag, "Forbidden")
        const missing = yield* edit(ledger.id, ledger.id, 1, fields).pipe(Effect.flip)
        assert.strictEqual(missing._tag, "NotFound")
      }))

    it.effect("draft.accept posts the entry once and links it", () =>
      Effect.gen(function* () {
        const { ledger, ashaMember, raviMember, meeraMember, finished } = yield* withDrafts
        const dinner = finished.drafts[0]!
        const { draft, entry } = yield* accept(ledger.id, dinner.id)
        assert.strictEqual(draft.status, "approved")
        assert.strictEqual(draft.entryId, entry.id)
        assert.strictEqual(draft.version, 2)
        assert.strictEqual(entry.kind, "spend+split")
        assert.strictEqual(entry.source, "bank_import")
        assert.strictEqual(entry.sourceRef, `draft:${dinner.id}`)
        assert.strictEqual(entry.payee, "Dinner at Rasoi")
        // ₹2,400 fronted by Ravi, split three ways.
        const dispatcher = yield* Dispatcher
        const balances = yield* dispatcher.run(balancesGet, { ledgerId: ledger.id }, asha)
        const member = (m: Member) => balances.members.find((b) => b.memberId === m.id)
        assert.strictEqual(member(raviMember)?.amount, paise(-1600))
        assert.strictEqual(member(ashaMember)?.amount, paise(800))
        assert.strictEqual(member(meeraMember)?.amount, paise(800))

        // Twice is a Conflict, and there is still one entry.
        const again = yield* accept(ledger.id, dinner.id).pipe(Effect.flip)
        assert.strictEqual(again._tag, "Conflict")
        const entries = yield* dispatcher.run(entryList, { ledgerId: ledger.id }, asha)
        assert.strictEqual(entries.length, 1)
        // A decided draft cannot be edited or discarded.
        const edited = yield* edit(ledger.id, dinner.id, 2, dinner.fields).pipe(Effect.flip)
        assert.strictEqual(edited._tag, "Conflict")
        const discarded = yield* dispatcher.run(draftDiscard, { ledgerId: ledger.id, draftId: dinner.id }, asha)
          .pipe(Effect.flip)
        assert.strictEqual(discarded._tag, "Conflict")
      }))

    it.effect("two accepts at once post one entry", () =>
      Effect.gen(function* () {
        const { ledger, finished } = yield* withDrafts
        const homestay = finished.drafts[1]!
        const results = yield* Effect.all(
          [accept(ledger.id, homestay.id), accept(ledger.id, homestay.id)].map(Effect.result),
          { concurrency: 2 },
        )
        assert.deepStrictEqual(results.map((r) => r._tag).sort(), ["Failure", "Success"])
        assert.strictEqual(yield* count("accounting.entries"), 1)
      }))

    it.effect("an agent may never accept a draft (D39)", () =>
      Effect.gen(function* () {
        const { ledger, finished } = yield* withDrafts
        const dinner = finished.drafts[0]!
        const forAsha = yield* accept(ledger.id, dinner.id, agentFor("asha")).pipe(Effect.flip)
        assert.strictEqual(forAsha._tag, "Forbidden")
        // Not even the extractor that drafted it.
        const byExtractor = yield* accept(ledger.id, dinner.id, extractor(asha.userId)).pipe(Effect.flip)
        assert.strictEqual(byExtractor._tag, "Forbidden")
        assert.strictEqual(yield* count("accounting.entries"), 0)
        // An agent may still edit and discard: those post nothing.
        yield* edit(ledger.id, dinner.id, 1, dinner.fields, agentFor("asha"))
      }))

    it.effect("draft.accept refuses participants, strangers and empty fields", () =>
      Effect.gen(function* () {
        const { space, ledger, raviMember, finished } = yield* withDrafts
        const refund = finished.drafts[2]!
        yield* grant(space.id, ravi, "participant")
        const participant = yield* accept(ledger.id, refund.id, ravi).pipe(Effect.flip)
        assert.strictEqual(participant._tag, "Forbidden")
        const outsider = yield* accept(ledger.id, refund.id, stranger).pipe(Effect.flip)
        assert.strictEqual(outsider._tag, "Forbidden")
        // No payer yet: the person must choose one.
        const empty = yield* accept(ledger.id, refund.id).pipe(Effect.flip)
        assert.strictEqual(empty._tag, "InvalidEntry")
        // Chosen, it posts as a payment into the uploader's custody.
        yield* edit(ledger.id, refund.id, 1, { ...refund.fields, payer: raviMember.id })
        const { entry } = yield* accept(ledger.id, refund.id)
        assert.strictEqual(entry.kind, "payment")
        assert.strictEqual(entry.postings.reduce((sum, p) => sum + p.amount, 0), 0)
      }))

    it.effect("draft.discard keeps the draft, marked rejected, and posts nothing", () =>
      Effect.gen(function* () {
        const { space, ledger, finished } = yield* withDrafts
        const dispatcher = yield* Dispatcher
        const homestay = finished.drafts[1]!
        yield* grant(space.id, ravi, "participant")
        const refused = yield* dispatcher.run(draftDiscard, { ledgerId: ledger.id, draftId: homestay.id }, ravi)
          .pipe(Effect.flip)
        assert.strictEqual(refused._tag, "Forbidden")
        const discarded = yield* dispatcher.run(draftDiscard, { ledgerId: ledger.id, draftId: homestay.id }, asha)
        assert.strictEqual(discarded.status, "rejected")
        assert.isNull(discarded.entryId)
        const again = yield* accept(ledger.id, homestay.id).pipe(Effect.flip)
        assert.strictEqual(again._tag, "Conflict")
        const listRefused = yield* dispatcher.run(draftList, { ledgerId: ledger.id }, ravi).pipe(Effect.flip)
        assert.strictEqual(listRefused._tag, "Forbidden")
        const listed = yield* dispatcher.run(draftList, { ledgerId: ledger.id }, asha)
        assert.deepStrictEqual(listed.map((d) => d.status), ["pending", "rejected", "pending"])
        assert.strictEqual(yield* count("accounting.entries"), 0)
      }))
  })
})
