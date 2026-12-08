// The real extractor, against Claude. Skipped unless ANTHROPIC_API_KEY is
// set: it costs money and needs the network. Run it by hand after changing
// the prompt or the model.
import { decodeRows, Extractor } from "@egre/accounting"
import { statementPdf } from "@egre/accounting/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"

describe.skipIf(process.env.ANTHROPIC_API_KEY === undefined)("Extractor (live, Claude)", () => {
  it.live(
    "reads the rows of a small statement",
    () =>
      Effect.gen(function* () {
        const extractor = yield* Extractor
        const raw = yield* extractor.extract({ filename: "hdfc-january.pdf", bytes: statementPdf() })
        const { rows, dropped } = decodeRows(raw)
        assert.strictEqual(dropped, 0)
        assert.deepStrictEqual(
          rows.map((row) => [row.date, row.amount, row.direction]),
          [["2026-01-10", 240_000, "out"], ["2026-01-11", 900_000, "out"], ["2026-01-12", 120_000, "out"]],
        )
      }).pipe(Effect.provide(Extractor.layer)),
    5 * 60_000,
  )
})
