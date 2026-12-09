// The MCP edge (D44): one tool per catalog command that only reads or drafts.
// Agents draft and people post (D39), so post and admin commands are not
// offered at all; dispatch refuses them from an agent anyway. A tool's name
// is the command's name, its description the command's doc, and its input
// and output the command's schemas. A call runs through dispatch as
// AgentActor{agentId, onBehalfOf}, from the caller's personal token (D52).
import { type AnyCommand, Dispatcher } from "@egre/commands"
import { coreErrors, Session } from "@egre/commands/edge"
import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { Auth } from "./Auth.ts"
import { modules } from "./catalog.ts"

export const mcpPath = "/mcp"

// An agent may run a command whose every effect is read or draft.
export const isAgentCommand = (command: AnyCommand): boolean =>
  command.effects.every((effect) => effect === "read" || effect === "draft")

// What a tool reports as its failure: an error of the core or of a module,
// with the statuses the HTTP edge gives them. Anything else is a bug and a
// defect (D54).
const failure = Schema.Union([...coreErrors, ...modules.flatMap((module) => module.api.errors)])
const isExpected = Schema.is(failure)

const toolFor = (command: AnyCommand) =>
  Tool.make(command.name, {
    description: command.doc,
    parameters: command.input,
    success: command.success,
    failure,
    failureMode: "return",
    dependencies: [Session],
  })

// The toolkit and its handlers, one per agent command of the catalog that
// the Dispatcher runs, the core's and every module's. Names, docs and
// schemas are read when the layer is built.
const toolsLayer = Layer.unwrap(
  Effect.gen(function* () {
    const dispatcher = yield* Dispatcher
    const commands = [...dispatcher.catalog.values()].filter(isAgentCommand)
    const toolkit = Toolkit.make(...commands.map(toolFor))
    // The tools come from a list, so TypeScript cannot pair each name with
    // its own input type; the casts below stand for that pairing. It holds
    // because each tool's parameters are its command's input schema, which
    // the toolkit decodes before it calls the handler of the same name.
    const handlers = Object.fromEntries(
      commands.map((command) => [
        command.name,
        (params: unknown) =>
          Effect.gen(function* () {
            const { actor } = yield* Session
            return yield* dispatcher.run(command, params, actor)
          }).pipe(Effect.catch((error) => (isExpected(error) ? Effect.fail(error) : Effect.die(error)))),
      ]),
    )
    return McpServer.toolkit(toolkit).pipe(Layer.provide(toolkit.toLayer(handlers as never)))
  }),
)

const bearerToken = (authorization: string | undefined): string => {
  const match = /^Bearer\s+(.+)$/i.exec(authorization ?? "")
  return match?.[1]?.trim() ?? ""
}

// Signs the MCP caller in from `Authorization: Bearer <personal token>`.
// Without a valid token the request gets a 401 before MCP sees it.
const AgentAuthentication = HttpRouter.middleware<{ provides: Session }>()(
  Effect.gen(function* () {
    const auth = yield* Auth
    return (httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const actor = yield* auth.agentOf(bearerToken(request.headers.authorization))
        return yield* Effect.provideService(httpEffect, Session, { actor })
      }).pipe(
        Effect.catchTag("Unauthenticated", (error) =>
          Effect.succeed(HttpServerResponse.jsonUnsafe(error, { status: 401 })),
        ),
      )
  }),
)

export const mcpLayer = McpServer.layerHttp({
  name: "egre",
  version: "1",
  instructions:
    "Egre keeps the books of groups and events. You act for the person whose token you hold. " +
    "You may read and add drafts; a person posts money.",
  path: mcpPath,
  protocols: [McpProtocol.v2025_11_25, McpProtocol.v2025_06_18, McpProtocol.v2025_03_26],
  registrations: toolsLayer,
}).pipe(Layer.provide(AgentAuthentication.layer))
