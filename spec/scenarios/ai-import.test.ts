// Scenario: Asha imports the retreat's bank statement (D9, D39), through the
// real app over HTTP. She uploads the PDF; the app reads it in the
// background (with the test extractor: EGRE_TEST_EXTRACTOR=1 in the
// harness) and drafts its rows. She makes Ravi the payer of one, accepts
// two, discards the third, and the balances move. Nothing posts until she
// accepts.
import { PdfContent } from "@egre/accounting"
import { statementPdf } from "@egre/accounting/testing"
import { assert, layer } from "@effect/vitest"
import { Handle, Slug } from "@egre/domain"
import { Effect, Schedule } from "effect"
import { App, type Person, Scenario } from "./harness.ts"

// A multipart upload, as the web app's file input sends it.
const uploadForm = (person: Person, ledgerId: string, bytes: Uint8Array, type = "application/pdf") =>
  Effect.gen(function* () {
    const { origin } = yield* App
    return yield* Effect.promise(async () => {
      const form = new FormData()
      form.append("file", new Blob([Buffer.from(bytes)], { type }), "hdfc-january.pdf")
      const response = await fetch(`${origin}/v1/ledgers/${ledgerId}/imports`, {
        method: "POST",
        headers: { authorization: person.authorization },
        body: form,
      })
      return { status: response.status, body: (await response.json()) as Record<string, unknown> }
    })
  })

layer(Scenario.layer, { excludeTestServices: true })("Scenario: Asha imports a bank statement", (it) => {
  it.effect("upload, review, accept: the balances move only on accept", () =>
    Effect.gen(function* () {
      const asha = yield* Scenario.signUp("Asha")
      const created = yield* asha.api.spaces.create({
        headers: {},
        payload: {
          kind: "event",
          slug: Slug.make("coorg-2026"),
          name: "Coorg retreat",
          handle: Handle.make("asha"),
          displayName: "Asha",
        },
      })
      const ledgerId = Scenario.booksOf(created).id
      const spaceId = created.space.id
      const ravi = yield* asha.api.members.add({
        params: { spaceId },
        headers: {},
        payload: { handle: Handle.make("ravi"), displayName: "Ravi", email: null },
      })

      // She uploads the statement as a form; the same file again, as JSON,
      // is a Conflict; a file that is not a PDF is refused.
      const uploaded = yield* uploadForm(asha, ledgerId, statementPdf())
      assert.strictEqual(uploaded.status, 200, JSON.stringify(uploaded.body))
      assert.strictEqual(uploaded.body.status, "pending")
      assert.strictEqual(uploaded.body.filename, "hdfc-january.pdf")
      const importId = uploaded.body.id as string
      const again = yield* asha.api.imports.create({
        params: { ledgerId },
        headers: {},
        payload: {
          filename: "again.pdf",
          contentType: "application/pdf",
          content: PdfContent.make(Buffer.from(statementPdf()).toString("base64")),
        },
      }).pipe(Effect.flip)
      assert.strictEqual(again._tag, "Conflict")
      const notPdf = yield* uploadForm(asha, ledgerId, new TextEncoder().encode("hello"), "text/plain")
      assert.strictEqual(notPdf.status, 422)

      // The app reads it in the background.
      const [ready] = yield* asha.api.imports.list({ params: { ledgerId } }).pipe(
        Effect.repeat({ until: ([i]) => i?.status !== "pending", schedule: Schedule.spaced("200 millis"), times: 100 }),
      )
      assert.strictEqual(ready!.id, importId)
      assert.strictEqual(ready!.status, "ready")
      assert.strictEqual(ready!.droppedRows, 1)

      const drafts = yield* asha.api.imports.drafts({ params: { ledgerId }, query: { import: ready!.id } })
      assert.deepStrictEqual(drafts.map((d) => d.fields.description), ["Dinner at Rasoi", "Homestay advance", "Bus tickets"])
      const [dinner, homestay, bus] = drafts
      const before = yield* asha.api.ledgers.balances({ params: { ledgerId } })
      assert.deepStrictEqual(before.accounts, [])

      // Ravi paid for dinner; Asha accepts it and the homestay, and discards the bus.
      const edited = yield* asha.api.imports.editDraft({
        params: { ledgerId, draftId: dinner!.id },
        headers: {},
        payload: { version: dinner!.version, fields: { ...dinner!.fields, payer: ravi.id } },
      })
      assert.strictEqual(edited.fields.payer, ravi.id)
      const accepted = yield* asha.api.imports.acceptDraft({ params: { ledgerId, draftId: dinner!.id }, headers: {} })
      assert.strictEqual(accepted.draft.entryId, accepted.entry.id)
      yield* asha.api.imports.acceptDraft({ params: { ledgerId, draftId: homestay!.id }, headers: {} })
      const twice = yield* asha.api.imports.acceptDraft({ params: { ledgerId, draftId: homestay!.id }, headers: {} })
        .pipe(Effect.flip)
      assert.strictEqual(twice._tag, "Conflict")
      const discarded = yield* asha.api.imports.discardDraft({ params: { ledgerId, draftId: bus!.id }, headers: {} })
      assert.strictEqual(discarded.status, "rejected")

      // ₹2,400 fronted by Ravi and ₹9,000 by Asha, each split between the two.
      const after = yield* asha.api.ledgers.balances({ params: { ledgerId } })
      const of = (id: string) => after.members.find((m) => m.memberId === id)?.amount
      assert.strictEqual(of(ravi.id), -240_000 + 120_000 + 450_000)
      assert.strictEqual(of(created.member.id), -900_000 + 120_000 + 450_000)
      const entries = yield* asha.api.entries.list({ params: { ledgerId }, query: {} })
      assert.deepStrictEqual(entries.map((e) => [e.payee, e.source]), [
        ["Dinner at Rasoi", "bank_import"],
        ["Homestay advance", "bank_import"],
      ])
    }))

  it.effect("a file the extractor cannot read fails with a reason", () =>
    Effect.gen(function* () {
      const kiran = yield* Scenario.signUp("Kiran")
      const created = yield* kiran.api.spaces.create({
        headers: {},
        payload: {
          kind: "event",
          slug: Slug.make("hampi-2026"),
          name: "Hampi",
          handle: Handle.make("kiran"),
          displayName: "Kiran",
        },
      })
      const ledgerId = Scenario.booksOf(created).id
      const uploaded = yield* uploadForm(kiran, ledgerId, statementPdf("egre-test-fail"))
      assert.strictEqual(uploaded.status, 200)
      const [failed] = yield* kiran.api.imports.list({ params: { ledgerId } }).pipe(
        Effect.repeat({ until: ([i]) => i?.status !== "pending", schedule: Schedule.spaced("200 millis"), times: 100 }),
      )
      assert.strictEqual(failed!.status, "failed")
      assert.strictEqual(failed!.error, "The test extractor could not read this file.")
      const drafts = yield* kiran.api.imports.drafts({ params: { ledgerId }, query: {} })
      assert.deepStrictEqual(drafts, [])
    }))
})
