import { Schema } from "effect"

// Ids are UUIDv7 strings (D32). Each kind has its own brand so that ids of
// different kinds cannot be mixed up (D59).
const Uuid = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)),
)

export const LedgerId = Uuid.pipe(Schema.brand("LedgerId"))
export type LedgerId = typeof LedgerId.Type
export const MemberId = Uuid.pipe(Schema.brand("MemberId"))
export type MemberId = typeof MemberId.Type
export const EntryId = Uuid.pipe(Schema.brand("EntryId"))
export type EntryId = typeof EntryId.Type
export const CommandId = Uuid.pipe(Schema.brand("CommandId"))
export type CommandId = typeof CommandId.Type
export const UserId = Schema.NonEmptyString.pipe(Schema.brand("UserId"))
export type UserId = typeof UserId.Type
export const InviteId = Uuid.pipe(Schema.brand("InviteId"))
export type InviteId = typeof InviteId.Type
export const DraftId = Uuid.pipe(Schema.brand("DraftId"))
export type DraftId = typeof DraftId.Type
export const OrgId = Uuid.pipe(Schema.brand("OrgId"))
export type OrgId = typeof OrgId.Type
