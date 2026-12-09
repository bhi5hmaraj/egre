// Personal tokens (D52, D79): a signed-in person makes a token for an agent.
// It is shown once, starts with egre_, is stored only as its SHA-256 hash,
// is listed without its text, and once revoked no longer signs an agent in.
// Another person can neither see nor revoke it.
import { assert, layer } from "@effect/vitest"
import { TestDatabase } from "@egre/db/testing"
import { Effect } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { createHash } from "node:crypto"
import { EdgeTest } from "../../apps/api/test-support/harness.ts"

const send = (method: "GET" | "DELETE", path: string, token?: string) =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient
    const request = method === "GET" ? HttpClientRequest.get(path) : HttpClientRequest.delete(path)
    return yield* http.execute(token === undefined ? request : request.pipe(HttpClientRequest.bearerToken(token)))
  })

// The status of an MCP initialize with this token.
const mcpStatus = (token: string) =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient
    const response = yield* http.execute(
      HttpClientRequest.post("/mcp").pipe(
        HttpClientRequest.setHeader("accept", "application/json, text/event-stream"),
        HttpClientRequest.bearerToken(token),
        HttpClientRequest.bodyJsonUnsafe({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "raw", version: "1" } },
        }),
      ),
    )
    return response.status
  })

layer(EdgeTest.layer)("personal tokens", (it) => {
  it.effect("are shown once, stored only as a hash, listed without their text, and revocable", () =>
    Effect.gen(function* () {
      const { token: session, userId } = yield* EdgeTest.signIn("asha@example.com", "Asha")
      const made = yield* EdgeTest.createToken(session, "Claude on my laptop")
      assert.match(made.token, /^egre_[A-Za-z0-9_-]{43}$/)
      assert.strictEqual(made.name, "Claude on my laptop")

      // The database has the SHA-256 of the token and never the token.
      const db = yield* TestDatabase
      const rows = yield* db.asOwner((sql) =>
        sql<{ owner: string; hash: string; text: string }>`
          SELECT user_id AS owner, encode(token_hash, 'hex') AS hash, row_to_json(t)::text AS text
          FROM personal_tokens t WHERE id = ${made.id}`
      )
      assert.strictEqual(rows.length, 1)
      assert.strictEqual(rows[0]!.owner, userId)
      assert.strictEqual(rows[0]!.hash, createHash("sha256").update(made.token).digest("hex"))
      assert.notInclude(rows[0]!.text, made.token.slice(5))

      // The list shows it, without the token.
      const listed = (yield* (yield* send("GET", "/api/tokens", session)).json) as ReadonlyArray<Record<string, unknown>>
      assert.deepStrictEqual(listed.map((t) => [t.id, t.name]), [[made.id, "Claude on my laptop"]])
      assert.notProperty(listed[0], "token")

      // It signs an agent in, until it is revoked; revoking again is fine.
      assert.strictEqual(yield* mcpStatus(made.token), 200)
      assert.strictEqual((yield* send("DELETE", `/api/tokens/${made.id}`, session)).status, 204)
      assert.strictEqual(yield* mcpStatus(made.token), 401)
      assert.strictEqual((yield* send("DELETE", `/api/tokens/${made.id}`, session)).status, 204)
      assert.deepStrictEqual(yield* (yield* send("GET", "/api/tokens", session)).json, [])
    }))

  it.effect("belong to their maker: another person cannot list or revoke them", () =>
    Effect.gen(function* () {
      const asha = yield* EdgeTest.signIn("asha2@example.com", "Asha")
      const ravi = yield* EdgeTest.signIn("ravi@example.com", "Ravi")
      const made = yield* EdgeTest.createToken(asha.token)
      assert.deepStrictEqual(yield* (yield* send("GET", "/api/tokens", ravi.token)).json, [])
      assert.strictEqual((yield* send("DELETE", `/api/tokens/${made.id}`, ravi.token)).status, 404)
      assert.strictEqual((yield* send("DELETE", "/api/tokens/not-a-token-id", ravi.token)).status, 404)
      assert.strictEqual(yield* mcpStatus(made.token), 200)
    }))

  it.effect("need a signed-in person, not a token, and a name", () =>
    Effect.gen(function* () {
      const asha = yield* EdgeTest.signIn("asha3@example.com", "Asha")
      const made = yield* EdgeTest.createToken(asha.token)
      assert.strictEqual((yield* send("GET", "/api/tokens")).status, 401)
      // A personal token cannot make or list tokens.
      assert.strictEqual((yield* send("GET", "/api/tokens", made.token)).status, 401)
      assert.strictEqual((yield* EdgeTest.postJson("/api/tokens", { name: "more" }, made.token)).status, 401)
      assert.strictEqual((yield* EdgeTest.postJson("/api/tokens", { name: "" }, asha.token)).status, 422)
      assert.strictEqual((yield* EdgeTest.postJson("/api/tokens", {}, asha.token)).status, 422)
    }))
})
