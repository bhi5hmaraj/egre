// The HTTP API: routes shaped by resource (D19, D36), each calling exactly one
// command. Payloads and successes are the catalog's own schemas, split
// between path and body, so routes and commands cannot drift (D59). This
// file is the contract that the typed client shares: no server code here.
import { Schema, Struct } from "effect"
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSecurity,
  OpenApi,
} from "effect/http-api"
import { Catalog } from "./catalog.ts"
import { domainErrors, InvalidInputError, UnauthenticatedError } from "./errors.ts"
import { Session } from "./Session.ts"

// The cookie Better Auth sets on sign-in. Over HTTPS it gets the __Secure-
// prefix; the middleware reads every request header either way.
export const sessionCookieName = "better-auth.session_token"

// Signs the caller in from the Better Auth session (D52) and provides Session.
export class Authentication extends HttpApiMiddleware.Service<Authentication, {
  provides: Session
}>()("egre/api/Authentication", {
  error: UnauthenticatedError,
  security: { session: HttpApiSecurity.apiKey({ in: "cookie", key: sessionCookieName }) },
}) {}

// A request whose path, query, headers or body fail the command's schema is
// InvalidInput (422), as when dispatch decodes the input itself.
export class InputErrors extends HttpApiMiddleware.Service<InputErrors>()("egre/api/InputErrors", {
  error: InvalidInputError,
}) {}

// A retried write returns the first result (D32).
export const idempotencyHeader = { "idempotency-key": Schema.optional(Schema.String) } as const

// People are in a space: /spaces/{spaceId}/... (D74). Money is in a ledger:
// /ledgers/{ledgerId}/... (D75).
const onSpace = ["spaceId"] as const
const onLedger = ["ledgerId"] as const
const input = Catalog

export class SpacesGroup extends HttpApiGroup.make("spaces").add(
  HttpApiEndpoint.post("create", "/spaces", {
    headers: idempotencyHeader,
    payload: input["space.create"].input,
    success: input["space.create"].success,
    error: domainErrors,
  }),
  HttpApiEndpoint.get("history", "/spaces/:spaceId/history", {
    params: input["command.history"].input.mapFields(Struct.pick(onSpace)),
    query: input["command.history"].input.mapFields(Struct.omit(onSpace)),
    success: input["command.history"].success,
    error: domainErrors,
  }),
) {}

export class MembersGroup extends HttpApiGroup.make("members").add(
  HttpApiEndpoint.post("add", "/spaces/:spaceId/members", {
    params: input["member.add"].input.mapFields(Struct.pick(onSpace)),
    headers: idempotencyHeader,
    payload: input["member.add"].input.mapFields(Struct.omit(onSpace)),
    success: input["member.add"].success,
    error: domainErrors,
  }),
  HttpApiEndpoint.get("list", "/spaces/:spaceId/members", {
    params: input["member.list"].input,
    success: input["member.list"].success,
    error: domainErrors,
  }),
) {}

export class RolesGroup extends HttpApiGroup.make("roles").add(
  HttpApiEndpoint.post("grant", "/spaces/:spaceId/roles", {
    params: input["role.grant"].input.mapFields(Struct.pick(onSpace)),
    headers: idempotencyHeader,
    payload: input["role.grant"].input.mapFields(Struct.omit(onSpace)),
    success: input["role.grant"].success,
    error: domainErrors,
  }),
  HttpApiEndpoint.delete("revoke", "/spaces/:spaceId/roles/:userId/:role", {
    params: input["role.revoke"].input,
    headers: idempotencyHeader,
    success: input["role.revoke"].success,
    error: domainErrors,
  }),
) {}

export class EntriesGroup extends HttpApiGroup.make("entries").add(
  HttpApiEndpoint.post("record", "/ledgers/:ledgerId/entries", {
    params: input["entry.record"].input.mapFields(Struct.pick(onLedger)),
    headers: idempotencyHeader,
    payload: input["entry.record"].input.mapFields(Struct.omit(onLedger)),
    success: input["entry.record"].success,
    error: domainErrors,
  }),
  HttpApiEndpoint.post("reverse", "/ledgers/:ledgerId/entries/:entryId/reversal", {
    params: input["entry.reverse"].input.mapFields(Struct.pick(["ledgerId", "entryId"])),
    headers: idempotencyHeader,
    payload: input["entry.reverse"].input.mapFields(Struct.omit(["ledgerId", "entryId"])),
    success: input["entry.reverse"].success,
    error: domainErrors,
  }),
  HttpApiEndpoint.get("list", "/ledgers/:ledgerId/entries", {
    params: input["entry.list"].input.mapFields(Struct.pick(onLedger)),
    query: input["entry.list"].input.mapFields(Struct.omit(onLedger)),
    success: input["entry.list"].success,
    error: domainErrors,
  }),
) {}

export class LedgersGroup extends HttpApiGroup.make("ledgers").add(
  HttpApiEndpoint.post("open", "/ledgers", {
    headers: idempotencyHeader,
    payload: input["ledger.open"].input,
    success: input["ledger.open"].success,
    error: domainErrors,
  }),
  HttpApiEndpoint.get("balances", "/ledgers/:ledgerId/balances", {
    params: input["balances.get"].input,
    success: input["balances.get"].success,
    error: domainErrors,
  }),
  HttpApiEndpoint.get("journal", "/ledgers/:ledgerId/journal", {
    params: input["ledger.export"].input,
    success: input["ledger.export"].success,
    error: domainErrors,
  }),
) {}

export class InvitesGroup extends HttpApiGroup.make("invites").add(
  HttpApiEndpoint.post("create", "/spaces/:spaceId/invites", {
    params: input["invite.create"].input.mapFields(Struct.pick(onSpace)),
    headers: idempotencyHeader,
    payload: input["invite.create"].input.mapFields(Struct.omit(onSpace)),
    success: input["invite.create"].success,
    error: domainErrors,
  }),
  HttpApiEndpoint.post("claim", "/invites/claims", {
    headers: idempotencyHeader,
    payload: input["invite.claim"].input,
    success: input["invite.claim"].success,
    error: domainErrors,
  }),
  HttpApiEndpoint.delete("revoke", "/spaces/:spaceId/invites/:inviteId", {
    params: input["invite.revoke"].input,
    headers: idempotencyHeader,
    success: input["invite.revoke"].success,
    error: domainErrors,
  }),
) {}

export class Api extends HttpApi.make("egre")
  .add(SpacesGroup)
  .add(MembersGroup)
  .add(RolesGroup)
  .add(EntriesGroup)
  .add(LedgersGroup)
  .add(InvitesGroup)
  .middleware(InputErrors)
  .middleware(Authentication)
  .prefix("/v1")
  .annotateMerge(OpenApi.annotations({ title: "Egre API", version: "1" }))
{}
