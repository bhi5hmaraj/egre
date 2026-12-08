// The extractor (D9): reads the money rows of an uploaded PDF. The real one
// asks Claude; the test one returns canned rows. It returns the rows as
// Claude wrote them: the import worker decodes them with ExtractedRow and
// counts the ones that do not decode.
import Anthropic from "@anthropic-ai/sdk"
import { Config, Context, Effect, Layer, Option, Redacted, Schema } from "effect"
import { importCategories } from "./importing.ts"

// Why a file could not be read, in words for the person who uploaded it.
export class ExtractionFailed extends Schema.TaggedError<ExtractionFailed>()("ExtractionFailed", {
  message: Schema.NonEmptyString,
}) {}

export interface ExtractorFile {
  readonly filename: string
  readonly bytes: Uint8Array
}

export const notSetUp = "AI import is not set up"
export const extractorModel = "claude-sonnet-5-5"

// The prompt and the shape of Claude's answer.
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

// What a person reads when the call itself fails.
const callFailed = (error: unknown): ExtractionFailed => {
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    return failed("AI import could not sign in to Claude. Check ANTHROPIC_API_KEY.")
  }
  if (error instanceof Anthropic.RateLimitError) return failed("Claude is busy. Upload the file again in a few minutes.")
  if (error instanceof Anthropic.APIConnectionTimeoutError) return failed("Claude took too long to read the file.")
  if (error instanceof Anthropic.APIConnectionError) return failed("Egre could not reach Claude. Try again later.")
  if (error instanceof Anthropic.APIError) {
    return failed(`Claude could not read the file (${error.status ?? "no status"}): ${error.message}`.slice(0, 500))
  }
  return failed("Claude could not read the file.")
}

export class Extractor extends Context.Service<Extractor, {
  readonly extract: (file: ExtractorFile) => Effect.Effect<ReadonlyArray<unknown>, ExtractionFailed>
}>()("egre/accounting/Extractor") {
  // Claude, with the key from ANTHROPIC_API_KEY. Without one the app still
  // starts, and every import fails with "AI import is not set up".
  static readonly layer = Layer.effect(
    Extractor,
    Effect.gen(function* () {
      const key = yield* Config.option(Config.Redacted("ANTHROPIC_API_KEY"))
      if (Option.isNone(key)) {
        yield* Effect.logWarning("ANTHROPIC_API_KEY is not set: AI import is off")
        return Extractor.of({ extract: () => Effect.fail(failed(notSetUp)) })
      }
      // The SDK retries connection errors, 429s and 5xxs twice by itself.
      const client = new Anthropic({ apiKey: Redacted.value(key.value), timeout: 10 * 60_000, maxRetries: 2 })

      const extract = Effect.fn("Extractor.extract")(function* (file: ExtractorFile) {
        const message = yield* Effect.tryPromise({
          try: (signal) =>
            client.beta.messages.stream(
              {
                model: extractorModel,
                max_tokens: 32_000,
                // On a policy decline, the API retries on the model's fallback.
                betas: ["server-side-fallback-2026-07-01"],
                fallbacks: "default",
                system,
                output_config: { format: { type: "json_schema", schema: answerSchema } },
                messages: [{
                  role: "user",
                  content: [
                    {
                      type: "document",
                      source: { type: "base64", media_type: "application/pdf", data: Buffer.from(file.bytes).toString("base64") },
                    },
                    { type: "text", text: "List the money rows of this file." },
                  ],
                }],
              },
              { signal },
            ).finalMessage(),
          catch: callFailed,
        })
        if (message.stop_reason === "refusal") return yield* failed("Claude would not read this file.")
        if (message.stop_reason === "max_tokens") {
          return yield* failed("The file has too many rows to read at once. Split it into smaller files.")
        }
        const text = message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("")
        const answer = yield* Effect.try({
          try: () => JSON.parse(text) as unknown,
          catch: () => failed("Claude's answer could not be read."),
        })
        const rows = (answer as { readonly rows?: unknown } | null)?.rows
        if (!Array.isArray(rows)) return yield* failed("Claude's answer could not be read.")
        return rows as ReadonlyArray<unknown>
      })

      return Extractor.of({ extract })
    }),
  )

  // Canned rows, for tests and the e2e server: three good rows (one of them
  // unsure) and one that does not decode. A file with "egre-test-fail" in
  // it fails.
  static readonly layerTest = Layer.succeed(
    Extractor,
    Extractor.of({
      extract: (file) =>
        Buffer.from(file.bytes).toString("latin1").includes("egre-test-fail")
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
