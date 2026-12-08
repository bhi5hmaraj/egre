// The S4 bridge (docs/plans/core-and-modules.md). S5 deletes this file.
//
// Members and invites belong to a space now (D74), but until S5 the core's
// commands still take a ledger id, as the routes and the model do, and
// event.create still makes the books. The accounting module owns ledgers, so
// it provides LedgerSpaces in its layer; the core only declares it, and never
// imports the module (D76).
import {
  LedgerId,
  type NotFound,
  OrgId,
  Slug,
  type SpaceId,
  SpaceKind,
  SpaceStatus,
} from "@egre/domain"
import { Context, type Effect, Schema } from "effect"

export class LedgerSpaces extends Context.Service<LedgerSpaces, {
  // The space a ledger belongs to. NotFound: no such ledger.
  readonly spaceOf: (ledgerId: LedgerId) => Effect.Effect<SpaceId, NotFound>
  // The ledger of a space. NotFound: the space has none.
  readonly ledgerOf: (spaceId: SpaceId) => Effect.Effect<LedgerId, NotFound>
  // Makes the ledger of a new space, for event.create.
  readonly open: (spaceId: SpaceId) => Effect.Effect<LedgerId>
}>()("egre/commands/LedgerSpaces") {}

// What event.create returned as its ledger before spaces: the space's fields
// under the ledger's id. A new ledger is open and keeps rupees (D26).
export class EventLedger extends Schema.Class<EventLedger>("Ledger")({
  id: LedgerId,
  orgId: OrgId,
  kind: SpaceKind,
  slug: Slug,
  name: Schema.NonEmptyString,
  currency: Schema.Literal("INR"),
  status: SpaceStatus,
}) {}
