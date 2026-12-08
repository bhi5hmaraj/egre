import { Schema } from "effect"
import { UserId } from "./ids.ts"

// Who runs a command (D38). An agent always acts for a user.
export class UserActor extends Schema.TaggedClass<UserActor>("UserActor")("user", {
  userId: UserId,
}) {}
export class AgentActor extends Schema.TaggedClass<AgentActor>("AgentActor")("agent", {
  agentId: Schema.NonEmptyString,
  onBehalfOf: UserId,
}) {}
export class SystemActor extends Schema.TaggedClass<SystemActor>("SystemActor")("system", {
  job: Schema.NonEmptyString,
}) {}
export const Actor = Schema.Union([UserActor, AgentActor, SystemActor])
export type Actor = typeof Actor.Type

// What a command does to the world (D37).
export const EffectTag = Schema.Literals(["read", "draft", "post", "admin", "external", "spend"])
export type EffectTag = typeof EffectTag.Type

// Roles on a ledger, as the app shows them (D46). They map to relations in
// the permission model: admin is organizer and treasurer.
export const Role = Schema.Literals(["owner", "admin", "participant"])
export type Role = typeof Role.Type
