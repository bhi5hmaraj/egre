// Scenario: an agent does the data entry (docs/testing.md, "3. Scenarios";
// D38, D39, D44, D52).
//
// Given Asha's personal token, when her agent connects over MCP, then it is
// offered only the commands that read or draft, it can add a member for her,
// and the command log shows the agent acting for Asha. When it tries to post
// money, every way in refuses it.
//
// Left out: drafts. The agent should create drafts that an admin approves,
// but drafts are not built yet; member.add is the draft command that exists.
import { entryRecord } from "@egre/accounting"
import { assert, layer } from "@effect/vitest"
import { Dispatcher } from "@egre/commands"
import { AgentActor, CalendarDate, Forbidden, Handle, Slug } from "@egre/domain"
import { Effect } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { App, rupees, Scenario } from "./harness.ts"

// The commands whose every effect is read or draft (D37, D39).
const readOrDraft = [
  "member.add",
  // D81: an agent may set the email of a member who has not joined.
  "member.update",
  "member.list",
  // D82: an agent may see who holds which role, never change it.
  "role.list",
  "entry.list",
  "balances.get",
  "ledger.insights",
  "ledger.export",
  "command.history",
  // AI import (D9): an agent may upload, read and draft, never accept.
  "import.create",
  "import.list",
  "import.finish",
  "draft.list",
  "draft.edit",
  "draft.discard",
]

layer(Scenario.layer, { excludeTestServices: true })("Scenario: an agent does the data entry", (it) => {
  it.effect("the agent adds a member for Asha over MCP and cannot post", () =>
    Effect.gen(function* () {
      // Given Asha's retreat and a personal token she made for her agent.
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
      const ledger = Scenario.booksOf(created)
      const spaceId = created.space.id
      const ledgerId = ledger.id
      const token = yield* Scenario.personalToken(asha)
      const theAgent = new AgentActor({ agentId: token.id, onBehalfOf: asha.userId })
      const donation = {
        _tag: "donation",
        date: CalendarDate.make("2026-02-01"),
        payee: "A well-wisher",
        memo: "",
        source: "agent_draft",
        sourceRef: null,
        amount: rupees(5_000),
        receivedBy: { _tag: "Bank", name: Slug.make("hdfc") },
        income: "Donations",
      } as const

      const { tools, added, listed, posted } = yield* Scenario.withMcp(token.token, (mcp) =>
        Effect.gen(function* () {
          // When the agent connects, then it is offered only read and draft tools.
          const tools = yield* mcp.listTools()
          const tool = (name: string) => tools.find((t) => t.name === name)!

          // When it adds Ravi, then he is a member.
          const added = yield* mcp.callTool({
            tool: tool("member.add"),
            arguments: { spaceId, handle: "ravi", displayName: "Ravi", email: null },
          })
          const listed = yield* mcp.callTool({ tool: tool("member.list"), arguments: { spaceId } })

          // When it asks for entry.record, which MCP does not offer, it is refused.
          const posted = yield* mcp
            .callTool({
              tool: { name: "entry.record", inputSchema: { type: "object" } } as never,
              arguments: { ledgerId, form: donation },
            })
            .pipe(Effect.match({ onFailure: () => "refused", onSuccess: (r) => (r.isError ? "refused" : "ran") }))
          return { tools, added, listed, posted }
        }))

      assert.sameMembers(tools.map((t) => t.name), readOrDraft)
      assert.isFalse(added.isError ?? false)
      assert.isFalse(listed.isError ?? false)
      assert.include(JSON.stringify(listed.structuredContent ?? listed.content), "ravi")
      assert.strictEqual(posted, "refused")

      // Asha sees Ravi on the books.
      const members = yield* asha.api.members.list({ params: { spaceId } })
      assert.deepStrictEqual(members.map((m) => m.handle as string), ["asha", "ravi"])

      // When the agent's actor reaches dispatch with entry.record directly,
      // then dispatch refuses it: agents may not post (D39).
      const dispatcher = yield* Dispatcher
      const refused = yield* dispatcher.run(entryRecord, { ledgerId, form: donation }, theAgent).pipe(Effect.flip)
      assert.deepStrictEqual(refused, new Forbidden({ action: "post", object: "command:entry.record" }))

      // And the HTTP API does not take the token at all: it signs in people
      // with a sign-in session, so the token is unauthenticated there, as a
      // Bearer token or as Clerk's session cookie.
      const { origin } = yield* App
      const http = yield* HttpClient.HttpClient
      for (const send of [
        HttpClientRequest.setHeader("authorization", `Bearer ${token.token}`),
        HttpClientRequest.setHeader("cookie", `__session=${token.token}`),
      ]) {
        const response = yield* http.execute(
          HttpClientRequest.post(`${origin}/v1/ledgers/${ledgerId}/entries`).pipe(
            send,
            HttpClientRequest.bodyJsonUnsafe({ form: donation }),
          ),
        )
        assert.strictEqual(response.status, 401)
      }

      // Then no money was posted,
      assert.lengthOf(yield* asha.api.entries.list({ params: { ledgerId }, query: {} }), 0)

      // and the command log shows the agent acting for Asha: the member it
      // added, and the post it was refused, with Asha's roles at the time.
      const history = yield* asha.api.spaces.history({ params: { spaceId }, query: {} })
      const byAgent = history
        .filter((row) => row.actor._tag === "agent")
        .map((row) => ({ name: row.name, actor: row.actor, status: row.status, error: row.error }))
        .reverse()
      assert.deepStrictEqual(byAgent, [
        { name: "member.add", actor: theAgent, status: "succeeded", error: null },
        {
          name: "entry.record",
          actor: theAgent,
          status: "failed",
          error: { _tag: "Forbidden", action: "post", object: "command:entry.record" },
        },
      ])
      const agentAdded = history.find((row) => row.name === "member.add")!
      assert.includeMembers([...agentAdded.roles], ["owner", "participant"])
    }))
})
