// The real extractor, against Gemini. Skipped unless GEMINI_API_KEY is
// set: it costs money and needs the network. Run it by hand after changing
// the prompt or the model.
import { decodeRows, Extractor, type ExtractorFile, spreadsheetText } from "@egre/accounting"
import { statementPdf, statementWorkbook } from "@egre/accounting/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"

const readsTheStatement = (file: ExtractorFile) =>
  Effect.gen(function* () {
    const extractor = yield* Extractor
    const raw = yield* extractor.extract(file)
    const { rows, dropped } = decodeRows(raw)
    assert.strictEqual(dropped, 0)
    assert.deepStrictEqual(
      rows.map((row) => [row.date, row.amount, row.direction]),
      [["2026-01-10", 240_000, "out"], ["2026-01-11", 900_000, "out"], ["2026-01-12", 120_000, "out"]],
    )
  }).pipe(Effect.provide(Extractor.layer))

describe.skipIf(process.env.GEMINI_API_KEY === undefined)("Extractor (live, Gemini)", () => {
  it.live(
    "reads the rows of a small statement",
    () => readsTheStatement({ kind: "pdf", filename: "hdfc-january.pdf", bytes: statementPdf() }),
    5 * 60_000,
  )

  it.live(
    "reads the rows of a small statement exported to Excel (D80)",
    () => {
      const text = spreadsheetText(statementWorkbook())
      assert.isString(text)
      return readsTheStatement({ kind: "spreadsheet", filename: "hdfc-january.xlsx", text: text as string })
    },
    5 * 60_000,
  )
})
