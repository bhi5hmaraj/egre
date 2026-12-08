import type { Actor } from "@egre/domain"
import { Context } from "effect"

// Who is calling, as the edge proved it (D38, D55). The HTTP middleware
// provides a UserActor from the Better Auth session cookie. The MCP middleware
// provides an AgentActor from a personal token (D52). Handlers pass the actor
// to dispatch and never look at cookies or tokens themselves.
export class Session extends Context.Service<Session, {
  readonly actor: Actor
}>()("egre/api/Session") {}
