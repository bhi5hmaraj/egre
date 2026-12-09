// The extractor (D9, D78, D80): reads the money rows of an uploaded file: a
// PDF, or a spreadsheet the import worker has turned into CSV text. The real
// one asks Gemini; the test one returns canned rows. It returns the rows as
// Gemini wrote them: the import worker decodes them with ExtractedRow and
// counts the ones that do not decode.
import { Config, Context, Effect, Layer, Option, Redacted, Schema } from "effect"
import { importCategories } from "./importing.ts"

// Why a file could not be read, in words for the person who uploaded it.
export class ExtractionFailed extends Schema.TaggedError<ExtractionFailed>()("ExtractionFailed", {
  message: Schema.NonEmptyString,
}) {}

// What the extractor reads: a PDF's bytes, or a spreadsheet's sheets as CSV
// text (Spreadsheet.ts).
export type ExtractorFile =
  | { readonly kind: "pdf"; readonly filename: string; readonly bytes: Uint8Array }
  | { readonly kind: "spreadsheet"; readonly filename: string; readonly text: string }

export const notSetUp = "AI import is not set up"
// The model, unless GEMINI_MODEL names another.
export const defaultExtractorModel = "gemini-4-hydrogen"

// The prompt and the shape of the answer.
const system = `You read one bank statement, receipt or invoice uploaded by the organizer of a group event in India, and list its money rows for them to review.

Each row is one movement of money:
- date: the day it happened, as YYYY-MM-DD.
- description: what it was for, short and plain, as a person would write it in the books.
- amount: in paise, a positive whole number (₹1 = 100 paise; ₹2,400.50 is 240050).
- direction: "out" if money was paid or left the account, "in" if money was received.
- counterparty: the other side, as the file names them (a shop, a person, a UPI handle). Empty if none.
- category: the closest of the given categories.
- confidence: from 0 to 1, how sure you are that this row's date, amount and direction are right. Lower it when the scan is hard to read or you had to guess.

A receipt or an invoice is usually one row, for its total. Leave out opening and closing balances, running balances, subtotals and taxes already inside a total. If the file has no money rows, return no rows.`

const answerSchema = {
  type: "object",
  properties: {
    rows: {
      type: "array",
      items: {
        type: "object",
        properties: {
          date: { type: "string", description: "YYYY-MM-DD" },
          description: { type: "string" },
          amount: { type: "integer", description: "Paise, positive" },
          direction: { type: "string", enum: ["in", "out"] },
          counterparty: { type: "string" },
          category: { type: "string", enum: [...importCategories] },
          confidence: { type: "number", description: "From 0 to 1" },
        },
        required: ["date", "description", "amount", "direction", "counterparty", "category", "confidence"],
        additionalProperties: false,
      },
    },
  },
  required: ["rows"],
  additionalProperties: false,
} as const

const failed = (message: string) => new ExtractionFailed({ message })

// Gemini's REST API (generateContent). A PDF goes inline, a spreadsheet as
// text, and the answer is JSON against answerSchema.
const endpoint = (model: string) =>
  `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`

// What a person reads when the call fails with this HTTP status.
export const statusFailure = (status: number, detail: string): ExtractionFailed => {
  if (status === 400 && /API key/i.test(detail)) return failed("AI import could not sign in to Gemini. Check GEMINI_API_KEY.")
  if (status === 401 || status === 403) return failed("AI import could not sign in to Gemini. Check GEMINI_API_KEY.")
  if (status === 404) return failed("The Gemini model is not available. Check GEMINI_MODEL.")
  if (status === 429) return failed("Gemini is busy. Upload the file again in a few minutes.")
  if (status >= 500) return failed("Gemini could not read the file just now. Try again later.")
  return failed(`Gemini could not read the file (${status}): ${detail}`.slice(0, 500))
}

// The rows in Gemini's answer, or why there are none.
export const rowsOfAnswer = (body: unknown): ReadonlyArray<unknown> | ExtractionFailed => {
  const answer = body as {
    readonly promptFeedback?: { readonly blockReason?: string }
    readonly candidates?: ReadonlyArray<{
      readonly finishReason?: string
      readonly content?: { readonly parts?: ReadonlyArray<{ readonly text?: string }> }
    }>
  } | null
  if (answer?.promptFeedback?.blockReason !== undefined) return failed("Gemini would not read this file.")
  const candidate = answer?.candidates?.[0]
  if (candidate === undefined) return failed("Gemini's answer could not be read.")
  if (candidate.finishReason === "MAX_TOKENS") {
    return failed("The file has too many rows to read at once. Split it into smaller files.")
  }
  if (candidate.finishReason !== undefined && candidate.finishReason !== "STOP") {
    return failed("Gemini would not read this file.")
  }
  const text = (candidate.content?.parts ?? []).map((part) => part.text ?? "").join("")
  try {
    const rows = (JSON.parse(text) as { readonly rows?: unknown } | null)?.rows
    return Array.isArray(rows) ? rows : failed("Gemini's answer could not be read.")
  } catch {
    return failed("Gemini's answer could not be read.")
  }
}

type Outcome =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly retry: boolean; readonly failure: ExtractionFailed }

// One call to Gemini. Busy (429) or broken (5xx, no connection) is worth
// another try; anything else is final.
const callOnce = async (url: string, key: string, body: string, signal: AbortSignal): Promise<Outcome> => {
  let response: Response
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body,
      signal: AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)]),
    })
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError"
    return {
      ok: false,
      retry: !timedOut,
      failure: failed(timedOut ? "Gemini took too long to read the file." : "Egre could not reach Gemini. Try again later."),
    }
  }
  let text: string
  try {
    text = await response.text()
  } catch {
    return { ok: false, retry: true, failure: failed("Egre could not reach Gemini. Try again later.") }
  }
  if (response.ok) return { ok: true, text }
  return {
    ok: false,
    retry: response.status === 429 || response.status >= 500,
    failure: statusFailure(response.status, text.slice(0, 300)),
  }
}

// The file, as parts of Gemini's request.
const fileParts = (file: ExtractorFile) =>
  file.kind === "pdf"
    ? [{ inlineData: { mimeType: "application/pdf", data: Buffer.from(file.bytes).toString("base64") } }]
    : [{
      text: `This file is a spreadsheet (${file.filename}), exported as CSV text: a "# Sheet: <name>" line ` +
        `starts each sheet, then its rows, with the columns as the file gives them. ` +
        `Dates in YYYY-MM-DD form are exact.\n\n${file.text}`,
    }]

// The generateContent request for one file.
export const geminiRequest = (file: ExtractorFile) => ({
  systemInstruction: { parts: [{ text: system }] },
  contents: [{
    role: "user",
    parts: [...fileParts(file), { text: "List the money rows of this file." }],
  }],
  generationConfig: {
    temperature: 0,
    maxOutputTokens: 32_000,
    responseMimeType: "application/json",
    responseJsonSchema: answerSchema,
  },
})

// Up to three tries, 2 and then 4 seconds apart.
const callGemini = async (url: string, key: string, body: string, signal: AbortSignal): Promise<Outcome> => {
  let outcome = await callOnce(url, key, body, signal)
  for (const wait of [2_000, 4_000]) {
    if (outcome.ok || !outcome.retry || signal.aborted) return outcome
    await new Promise((resolve) => setTimeout(resolve, wait))
    outcome = await callOnce(url, key, body, signal)
  }
  return outcome
}

export class Extractor extends Context.Service<Extractor, {
  readonly extract: (file: ExtractorFile) => Effect.Effect<ReadonlyArray<unknown>, ExtractionFailed>
}>()("egre/accounting/Extractor") {
  // Gemini, with the key from GEMINI_API_KEY and the model from GEMINI_MODEL.
  // Without a key the app still starts, and every import fails with "AI
  // import is not set up".
  static readonly layer = Layer.effect(
    Extractor,
    Effect.gen(function* () {
      const key = yield* Config.option(Config.Redacted("GEMINI_API_KEY"))
      const model = yield* Config.String("GEMINI_MODEL").pipe(Config.withDefault(defaultExtractorModel))
      if (Option.isNone(key)) {
        yield* Effect.logWarning("GEMINI_API_KEY is not set: AI import is off")
        return Extractor.of({ extract: () => Effect.fail(failed(notSetUp)) })
      }

      const extract = Effect.fn("Extractor.extract")(function* (file: ExtractorFile) {
        const outcome = yield* Effect.tryPromise({
          try: (signal) => callGemini(endpoint(model), Redacted.value(key.value), JSON.stringify(geminiRequest(file)), signal),
          catch: () => failed("Egre could not reach Gemini. Try again later."),
        })
        if (!outcome.ok) return yield* outcome.failure
        const body = yield* Effect.try({
          try: () => JSON.parse(outcome.text) as unknown,
          catch: () => failed("Gemini's answer could not be read."),
        })
        const rows = rowsOfAnswer(body)
        return rows instanceof ExtractionFailed ? yield* rows : rows
      })

      return Extractor.of({ extract })
    }),
  )

  // Canned rows, for tests and the e2e server, whatever the kind of file:
  // three good rows (one of them unsure) and one that does not decode. A
  // file with "egre-test-fail" in it fails.
  static readonly layerTest = Layer.succeed(
    Extractor,
    Extractor.of({
      extract: (file) =>
        (file.kind === "pdf" ? Buffer.from(file.bytes).toString("latin1") : file.text).includes("egre-test-fail")
          ? Effect.fail(failed("The test extractor could not read this file."))
          : Effect.succeed(testRows),
    }),
  )
}

export const testRows: ReadonlyArray<unknown> = [
  {
    date: "2026-01-10",
    description: "Dinner at Rasoi",
    amount: 240_000,
    direction: "out",
    counterparty: "Rasoi Restaurant",
    category: "Food",
    confidence: 0.95,
  },
  {
    date: "2026-01-11",
    description: "Homestay advance",
    amount: 900_000,
    direction: "out",
    counterparty: "Coorg Homestays",
    category: "Accommodation",
    confidence: 0.9,
  },
  {
    date: "2026-01-12",
    description: "Bus tickets",
    amount: 120_000,
    direction: "out",
    counterparty: "KSRTC",
    category: "Travel",
    confidence: 0.4,
  },
  // Not a row: no date, no description, a negative amount.
  { date: "12/01/2026", description: "", amount: -500, direction: "out", counterparty: "", category: "Food", confidence: 2 },
]
