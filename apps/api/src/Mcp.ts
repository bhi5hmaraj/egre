// The MCP edge (D44): one tool per catalog command that only reads or drafts.
// Agents draft and people post (D39), so post and admin commands are not
// offered at all; dispatch refuses them from an agent anyway. A tool's name
// is the command's name, its description the command's doc, and its input
// and output the command's schemas. A call runs through dispatch as
// AgentActor{agentId, onBehalfOf}, from the caller's personal token (D52).
import { Dispatcher } from "@egre/commands"
import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { Auth } from "./Auth.ts"
import { Catalog, type CommandName, commandNames } from "./catalog.ts"
import { domainErrors } from "./errors.ts"
import { runCommand } from "./runCommand.ts"
import { Session } from "./Session.ts"

export const mcpPath = "/mcp"

// The commands an agent may run: those whose every effect is read or draft.
export const agentCommands: ReadonlyArray<CommandName> = commandNames.filter((name) =>
  Catalog[name].effects.every((effect) => effect === "read" || effect === "draft"),
)

const DomainFailure = Schema.Union(domainErrors)

const toolFor = (name: CommandName, doc: string) =>
  Tool.make(name, {
    description: doc,
    parameters: Catalog[name].input,
    success: Catalog[name].success,
    failure: DomainFailure,
    failureMode: "return",
    dependencies: [Session],
  })

// The toolkit and its handlers. Descriptions come from the commands that
// the Dispatcher runs, so they are read when the layer is built.
const toolsLayer = Layer.unwrap(
  Effect.gen(function* () {
    const dispatcher = yield* Dispatcher
    const tools = agentCommands.map((name) => toolFor(name, dispatcher.catalog.get(name)?.doc ?? name))
    const toolkit = Toolkit.make(...tools)
    // The tools come from a list, so TypeScript cannot pair each name with
    // its own input type; the casts below stand for that pairing. It holds
    // because each tool's parameters are its command's catalog input, which
    // the toolkit decodes before it calls the handler of the same name.
    const handlers = Object.fromEntries(
      agentCommands.map((name) => [
        name,
        (params: unknown) =>
          runCommand(name, params as never).pipe(Effect.provideService(Dispatcher, dispatcher)),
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
