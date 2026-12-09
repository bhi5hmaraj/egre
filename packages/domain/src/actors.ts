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

// What a command does to the world (D37). The tags are general (D76):
// `post` appends to an insert-only record that a module keeps, such as the
// books of accounting.
export const EffectTag = Schema.Literals(["read", "draft", "post", "admin", "external", "spend"])
export type EffectTag = typeof EffectTag.Type

// Roles in a space, as the app shows them (D46). Each is a relation on the
// space in the permission model. An admin organizes the space, and modules
// give admins their own powers, such as accounting's treasurer.
export const Role = Schema.Literals(["owner", "admin", "participant"])
export type Role = typeof Role.Type
