// How the Gemini extractor (D78) reads Gemini's answers and errors, without
// calling Gemini: the live test does that.
import { ExtractionFailed, Extractor, type ExtractorFile, geminiRequest, rowsOfAnswer, statusFailure, testRows } from "@egre/accounting"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"

const answer = (text: string, finishReason = "STOP") => ({
  candidates: [{ finishReason, content: { parts: [{ text }] } }],
})

const message = (x: unknown) => (x instanceof ExtractionFailed ? x.message : "rows")

describe("Gemini's answer", () => {
  it("gives the rows of a finished answer, its text parts joined", () => {
    const body = { candidates: [{ finishReason: "STOP", content: { parts: [{ text: '{"rows":[{"a"' }, { text: ":1}]}" }] } }] }
    assert.deepStrictEqual(rowsOfAnswer(body), [{ a: 1 }])
  })

  it("gives no rows for a file with none", () => {
    assert.deepStrictEqual(rowsOfAnswer(answer('{"rows":[]}')), [])
  })

  it("asks for smaller files when the answer was cut off", () => {
    assert.match(message(rowsOfAnswer(answer('{"rows":[', "MAX_TOKENS"))), /Split it into smaller files/)
  })

  it("says Gemini would not read a blocked file or a refused answer", () => {
    assert.strictEqual(message(rowsOfAnswer({ promptFeedback: { blockReason: "SAFETY" } })), "Gemini would not read this file.")
    assert.strictEqual(message(rowsOfAnswer(answer("", "SAFETY"))), "Gemini would not read this file.")
  })

  it("refuses an answer that is not the agreed JSON", () => {
    for (const body of [answer("not json"), answer('{"lines":[]}'), {}, null]) {
      assert.strictEqual(message(rowsOfAnswer(body)), "Gemini's answer could not be read.")
    }
  })
})

describe("Gemini's errors, in words", () => {
  it("names the key for a bad key", () => {
    assert.match(statusFailure(400, "API key not valid. Please pass a valid API key.").message, /GEMINI_API_KEY/)
    assert.match(statusFailure(403, "").message, /GEMINI_API_KEY/)
  })

  it("names the model for an unknown model", () => {
    assert.match(statusFailure(404, "models/x is not found").message, /GEMINI_MODEL/)
  })

  it("asks to try later when Gemini is busy or failing", () => {
    assert.match(statusFailure(429, "").message, /busy/)
    assert.match(statusFailure(503, "").message, /Try again later/)
  })

  it("keeps other errors short", () => {
    assert.isAtMost(statusFailure(400, "x".repeat(2_000)).message.length, 500)
  })
})

describe("What the extractor sends Gemini (D80)", () => {
  const pdf: ExtractorFile = { kind: "pdf", filename: "hdfc.pdf", bytes: new TextEncoder().encode("%PDF-1.4\n%%EOF\n") }
  const sheet: ExtractorFile = {
    kind: "spreadsheet",
    filename: "hdfc.xlsx",
    text: "# Sheet: Statement\nDate,Narration,Withdrawal\n2026-01-10,RASOI,2400\n",
  }

  it("a PDF goes inline, as it is", () => {
    const [content] = geminiRequest(pdf).contents
    assert.deepStrictEqual(content!.parts, [
      { inlineData: { mimeType: "application/pdf", data: Buffer.from(pdf.bytes).toString("base64") } },
      { text: "List the money rows of this file." },
    ])
  })

  it("a spreadsheet goes as its CSV text, said to be a spreadsheet, and no file inline", () => {
    const [content] = geminiRequest(sheet).contents
    const [first, last] = content!.parts
    assert.notProperty(first, "inlineData")
    const text = (first as { readonly text: string }).text
    assert.match(text, /spreadsheet/)
    assert.match(text, /columns as the file gives them/)
    assert.isTrue(text.endsWith(sheet.text))
    assert.deepStrictEqual(last, { text: "List the money rows of this file." })
  })

  it("asks the same of both: the same instructions and the same JSON answer", () => {
    const { contents: _pdf, ...forPdf } = geminiRequest(pdf)
    const { contents: _sheet, ...forSheet } = geminiRequest(sheet)
    assert.deepStrictEqual(forSheet, forPdf)
    assert.strictEqual(forPdf.generationConfig.responseMimeType, "application/json")
  })
})

describe("The test extractor", () => {
  const extract = (file: ExtractorFile) =>
    Effect.gen(function* () {
      return yield* (yield* Extractor).extract(file)
    }).pipe(Effect.provide(Extractor.layerTest))

  it.effect("gives its canned rows for every kind of file, and fails a file marked egre-test-fail", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* extract({ kind: "pdf", filename: "a.pdf", bytes: new Uint8Array([1]) }), testRows)
      assert.deepStrictEqual(yield* extract({ kind: "spreadsheet", filename: "a.csv", text: "a,b" }), testRows)
      const failed = yield* extract({ kind: "spreadsheet", filename: "a.csv", text: "egre-test-fail" }).pipe(Effect.flip)
      assert.strictEqual(failed.message, "The test extractor could not read this file.")
    }))
})
