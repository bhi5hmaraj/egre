// The MCP edge (D39, D44, D52): an agent with a personal token sees only the
// commands that read or draft, and its calls reach dispatch as an agent
// acting for the person who made the token.
import { assert, layer } from "@effect/vitest"
import { AgentActor, Handle, NotFound, Slug, SpaceId } from "@egre/domain"
import { Effect, Layer } from "effect"
import { McpClient, McpProtocol } from "effect/ai"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { FakeDispatcher, fakeDocs } from "../../apps/api/test-support/FakeDispatcher.ts"
import { EdgeTest } from "../../apps/api/test-support/harness.ts"

const password = "correct horse battery"

// The commands whose effects are only read or draft, from the catalog.
const agentTools = ["member.add", "member.list", "entry.list", "balances.get", "ledger.insights", "ledger.export", "command.history"]

// An organizer with an event and its books, and a personal token they made.
const organizerWithToken = (n: number) =>
  Effect.gen(function* () {
    const { cookie, userId } = yield* EdgeTest.signUp(`organizer${n}@example.com`, password, `Organizer ${n}`)
    const client = yield* EdgeTest.client(cookie)
    const created = yield* client.spaces.create({
      headers: {},
      payload: {
        kind: "event",
        slug: Slug.make(`retreat-${n}`),
        name: "Retreat",
        handle: Handle.make("asha"),
        displayName: "Asha",
      },
    })
    // The books open in the same call (D76).
    const { space } = created
    const ledger = created.modules.accounting!
    const token = yield* EdgeTest.createToken(cookie)
    return { userId, space, ledger, token }
  })

// Runs `use` with an MCP client that sends this token.
const withMcp = <A, E, R>(token: string, use: (client: McpClient.McpClient) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const origin = yield* EdgeTest.origin
    const mcp = McpClient.layerHttp({
      name: "edge-test",
      version: "1",
      protocol: McpProtocol.v2025_11_25,
      url: `${origin}/mcp`,
      headers: { authorization: `Bearer ${token}` },
    }).pipe(Layer.provide(FetchHttpClient.layer))
    return yield* Effect.flatMap(McpClient.McpClient, use).pipe(Effect.provide(mcp))
  })

const initialize = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "raw", version: "1" } },
}

const postMcp = (authorization: string | undefined) =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient
    return yield* http.execute(
      HttpClientRequest.post("/mcp").pipe(
        HttpClientRequest.setHeader("accept", "application/json, text/event-stream"),
        authorization === undefined ? (r) => r : HttpClientRequest.setHeader("authorization", authorization),
        HttpClientRequest.bodyJsonUnsafe(initialize),
      ),
    )
  })

layer(EdgeTest.layer)("MCP edge", (it) => {
  it.effect("answers 401 without a valid personal token", () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* postMcp(undefined)).status, 401)
      assert.strictEqual((yield* postMcp("Bearer egre_not-a-real-token")).status, 401)
      const { cookie } = yield* EdgeTest.signUp("cookie-only@example.com", password, "Cookie")
      // A session cookie is not a token.
      const http = yield* HttpClient.HttpClient
      const withCookie = yield* http.execute(
        HttpClientRequest.post("/mcp").pipe(
          HttpClientRequest.setHeader("accept", "application/json, text/event-stream"),
          HttpClientRequest.setHeader("cookie", cookie),
          HttpClientRequest.bodyJsonUnsafe(initialize),
        ),
      )
      assert.strictEqual(withCookie.status, 401)
    }))

  it.effect("lists one tool per read or draft command, named and described like the command", () =>
    Effect.gen(function* () {
      const { token } = yield* organizerWithToken(1)
      assert.match(token.key, /^egre_/)
      const tools = yield* withMcp(token.key, (client) => client.listTools())
      assert.sameMembers(
        tools.map((tool) => tool.name),
        agentTools,
      )
      for (const tool of tools) {
        assert.strictEqual(tool.description, fakeDocs[tool.name as keyof typeof fakeDocs])
        assert.strictEqual(tool.inputSchema.type, "object")
      }
    }))

  it.effect("runs a tool through dispatch as an agent acting for the token's owner", () =>
    Effect.gen(function* () {
      const fake = yield* FakeDispatcher
      const { userId, space, token } = yield* organizerWithToken(2)
      const result = yield* withMcp(token.key, (client) =>
        Effect.gen(function* () {
          const tools = yield* client.listTools()
          const memberList = tools.find((tool) => tool.name === "member.list")!
          return yield* client.callTool({ tool: memberList, arguments: { spaceId: space.id } })
        }))
      assert.isFalse(result.isError ?? false)
      assert.include(JSON.stringify(result.structuredContent ?? result.content), "asha")

      const call = (yield* fake.calls).at(-1)!
      assert.strictEqual(call.name, "member.list")
      assert.deepStrictEqual(call.input, { spaceId: space.id })
      assert.deepStrictEqual(call.actor, new AgentActor({ agentId: token.id, onBehalfOf: userId }))
    }))

  it.effect("drafts through dispatch, and reports a command's failure as a tool error", () =>
    Effect.gen(function* () {
      const fake = yield* FakeDispatcher
      const { space, token } = yield* organizerWithToken(3)
      const [added, failed] = yield* withMcp(token.key, (client) =>
        Effect.gen(function* () {
          const tools = yield* client.listTools()
          const memberAdd = tools.find((tool) => tool.name === "member.add")!
          const added = yield* client.callTool({
            tool: memberAdd,
            arguments: { spaceId: space.id, handle: "ravi", displayName: "Ravi", email: null },
          })
          yield* fake.failNext(new NotFound({ resource: "space", id: "missing" }))
          const failed = yield* client
            .callTool({
              tool: memberAdd,
              arguments: {
                spaceId: SpaceId.make("00000000-0000-7000-8000-0000000000ff"),
                handle: "kiran",
                displayName: "Kiran",
                email: null,
              },
            })
            .pipe(Effect.match({ onFailure: (error) => ({ error }), onSuccess: (result) => ({ result }) }))
          return [added, failed] as const
        }))
      assert.isFalse(added.isError ?? false)
      assert.strictEqual((yield* fake.calls).at(-2)!.name, "member.add")
      assert.include(JSON.stringify(failed), "NotFound")
    }))

  it.effect("does not offer or run post and admin commands", () =>
    Effect.gen(function* () {
      const fake = yield* FakeDispatcher
      const { ledger, token } = yield* organizerWithToken(4)
      const before = (yield* fake.calls).length
      // A raw tools/call for entry.record, which the server never registered.
      const outcome = yield* withMcp(token.key, (client) =>
        client
          .callTool({
            tool: { name: "entry.record", inputSchema: { type: "object" } } as never,
            arguments: { ledgerId: ledger.id },
          })
          .pipe(Effect.match({ onFailure: () => "refused", onSuccess: (r) => (r.isError ? "refused" : "ran") })),
      )
      assert.strictEqual(outcome, "refused")
      assert.strictEqual((yield* fake.calls).length, before)
    }))
})
