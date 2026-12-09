// How the Gemini extractor (D78) reads Gemini's answers and errors, without
// calling Gemini: the live test does that.
import { ExtractionFailed, rowsOfAnswer, statusFailure } from "@egre/accounting"
import { assert, describe, it } from "@effect/vitest"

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
