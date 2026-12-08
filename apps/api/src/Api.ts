// The HTTP API: routes shaped by resource (D19, D36), each calling exactly one
// command. Payloads and successes are the catalog's own schemas, split
// between path and body, so routes and commands cannot drift (D59). This
// file is the contract that the typed client shares: no server code here.
import { accountingApi } from "@egre/accounting"
import { CoreCatalog } from "@egre/commands"
import { apiId, coreErrors, idempotencyHeader, served } from "@egre/commands/edge"
import { Struct } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"

// People are in a space: /spaces/{spaceId}/... (D74). Each module serves its
// own routes (D76); accounting's are under /ledgers/{ledgerId}/... (D75).
const onSpace = ["spaceId"] as const
const input = CoreCatalog

export class SpacesGroup extends HttpApiGroup.make("spaces").add(
  HttpApiEndpoint.post("create", "/spaces", {
    headers: idempotencyHeader,
    payload: input["space.create"].input,
    success: input["space.create"].success,
    error: coreErrors,
  }),
  HttpApiEndpoint.get("history", "/spaces/:spaceId/history", {
    params: input["command.history"].input.mapFields(Struct.pick(onSpace)),
    query: input["command.history"].input.mapFields(Struct.omit(onSpace)),
    success: input["command.history"].success,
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
export const coreGroups = [served(SpacesGroup), served(MembersGroup), served(RolesGroup), served(InvitesGroup)] as const

// The core's groups and each module's. A module's groups come `served` from
// the module, so the API adds no middleware or prefix of its own.
export class Api extends HttpApi.make(apiId)
  .add(...coreGroups)
  .add(...accountingApi.groups)
  .annotateMerge(OpenApi.annotations({ title: "Egre API", version: "1" }))
{}
