// The HTTP API: routes shaped by resource (D19, D36), each calling exactly one
// command, except the two space reads, which run none (SpaceReader).
// Payloads and successes are the catalog's own schemas, split between path
// and body, so routes and commands cannot drift (D59). This file is the contract that the typed client shares: no server code here.
import { AccountingCatalog, accountingApi } from "@egre/accounting"
import { CoreCatalog, OnSpace, SpaceView } from "@egre/commands"
import { apiId, coreErrors, idempotencyHeader, served } from "@egre/commands/edge"
import { Schema, Struct } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"

// People are in a space: /spaces/{spaceId}/... (D74). Each module serves its
// own routes (D76); accounting's are under /ledgers/{ledgerId}/... (D75).
const onSpace = ["spaceId"] as const
const onMember = ["spaceId", "memberId"] as const
const input = CoreCatalog

// What turning modules on returned, typed (D76). The core returns each
// module's result as plain JSON, since it names no module; the app knows
// its modules. A module is here when it was turned on: accounting returns
// the ledger it opened. handlers.ts checks at startup that every module
// with an enable command is here.
export const ModuleResults = Schema.Struct({
  accounting: Schema.optionalKey(AccountingCatalog["ledger.open"].success),
})

// space.create as a client sees it: the space, the member, and what each
// module it turned on set up, so one call starts an event with its books.
export const SpaceCreated = Schema.Struct({ ...input["space.create"].success.fields, modules: ModuleResults })

// A space as its people see it (SpaceReader): the space, the viewer's roles
// in it, and what each module it has turned on shows, typed as what turning
// it on returned. The app's modules each have a view (handlers.ts checks).
export const SpaceDetails = Schema.Struct({ ...SpaceView.fields, modules: ModuleResults })

export class SpacesGroup extends HttpApiGroup.make("spaces").add(
  // The spaces where the caller holds a role or is a claimed member, newest
  // first. Reads, not commands: they are not logged (SpaceReader).
  HttpApiEndpoint.get("list", "/spaces", {
    success: Schema.Array(SpaceDetails),
    error: coreErrors,
  }),
  // One of those spaces; any other is Forbidden, whether or not it exists.
  HttpApiEndpoint.get("get", "/spaces/:spaceId", {
    params: Schema.Struct(OnSpace),
    success: SpaceDetails,
    error: coreErrors,
  }),
  HttpApiEndpoint.post("create", "/spaces", {
    headers: idempotencyHeader,
    payload: input["space.create"].input,
    success: SpaceCreated,
    error: coreErrors,
  }),
  HttpApiEndpoint.get("history", "/spaces/:spaceId/history", {
    params: input["command.history"].input.mapFields(Struct.pick(onSpace)),
    query: input["command.history"].input.mapFields(Struct.omit(onSpace)),
    success: input["command.history"].success,
    error: coreErrors,
  }),
) {}

export class ModulesGroup extends HttpApiGroup.make("modules").add(
  // Turns a module on in a space later (D76).
  HttpApiEndpoint.post("enable", "/spaces/:spaceId/modules", {
    params: input["module.enable"].input.mapFields(Struct.pick(onSpace)),
    headers: idempotencyHeader,
    payload: input["module.enable"].input.mapFields(Struct.omit(onSpace)),
    success: ModuleResults,
    error: coreErrors,
  }),
) {}

export class MembersGroup extends HttpApiGroup.make("members").add(
  HttpApiEndpoint.post("add", "/spaces/:spaceId/members", {
    params: input["member.add"].input.mapFields(Struct.pick(onSpace)),
    headers: idempotencyHeader,
    payload: input["member.add"].input.mapFields(Struct.omit(onSpace)),
    success: input["member.add"].success,
    error: coreErrors,
  }),
  // Sets or clears the email of a member who has not joined (D81).
  HttpApiEndpoint.patch("update", "/spaces/:spaceId/members/:memberId", {
    params: input["member.update"].input.mapFields(Struct.pick(onMember)),
    headers: idempotencyHeader,
    payload: input["member.update"].input.mapFields(Struct.omit(onMember)),
    success: input["member.update"].success,
    error: coreErrors,
  }),
  HttpApiEndpoint.get("list", "/spaces/:spaceId/members", {
    params: input["member.list"].input,
    success: input["member.list"].success,
    error: coreErrors,
  }),
) {}

export class RolesGroup extends HttpApiGroup.make("roles").add(
  HttpApiEndpoint.post("grant", "/spaces/:spaceId/roles", {
    params: input["role.grant"].input.mapFields(Struct.pick(onSpace)),
    headers: idempotencyHeader,
    payload: input["role.grant"].input.mapFields(Struct.omit(onSpace)),
    success: input["role.grant"].success,
    error: coreErrors,
  }),
  HttpApiEndpoint.delete("revoke", "/spaces/:spaceId/roles/:userId/:role", {
    params: input["role.revoke"].input,
    headers: idempotencyHeader,
    success: input["role.revoke"].success,
    error: coreErrors,
  }),
  // Who holds a role of their own in the space (D82).
  HttpApiEndpoint.get("list", "/spaces/:spaceId/roles", {
    params: input["role.list"].input,
    success: input["role.list"].success,
    error: coreErrors,
  }),
  // Makes a member who has joined its owner, an admin or only a participant (D82).
  HttpApiEndpoint.put("set", "/spaces/:spaceId/members/:memberId/role", {
    params: input["role.set"].input.mapFields(Struct.pick(onMember)),
    headers: idempotencyHeader,
    payload: input["role.set"].input.mapFields(Struct.omit(onMember)),
    success: input["role.set"].success,
    error: coreErrors,
  }),
) {}

export class InvitesGroup extends HttpApiGroup.make("invites").add(
  HttpApiEndpoint.post("create", "/spaces/:spaceId/invites", {
    params: input["invite.create"].input.mapFields(Struct.pick(onSpace)),
    headers: idempotencyHeader,
    payload: input["invite.create"].input.mapFields(Struct.omit(onSpace)),
    success: input["invite.create"].success,
    error: coreErrors,
  }),
  HttpApiEndpoint.post("claim", "/invites/claims", {
    headers: idempotencyHeader,
    payload: input["invite.claim"].input,
    success: input["invite.claim"].success,
    error: coreErrors,
  }),
  HttpApiEndpoint.delete("revoke", "/spaces/:spaceId/invites/:inviteId", {
    params: input["invite.revoke"].input,
    headers: idempotencyHeader,
    success: input["invite.revoke"].success,
    error: coreErrors,
  }),
) {}

// The core's groups as the app serves them: under /v1, signed in.
export const coreGroups = [
  served(SpacesGroup),
  served(ModulesGroup),
  served(MembersGroup),
  served(RolesGroup),
  served(InvitesGroup),
] as const

// The core's groups and each module's. A module's groups come `served` from
// the module, so the API adds no middleware or prefix of its own.
export class Api extends HttpApi.make(apiId)
  .add(...coreGroups)
  .add(...accountingApi.groups)
  .annotateMerge(OpenApi.annotations({ title: "Egre API", version: "1" }))
{}
