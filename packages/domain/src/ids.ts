import { Context, Effect, Layer, Schema } from "effect"
import { uuidV7Unsafe } from "effect/crypto/SecureRandom"

// Ids are UUIDv7 strings (D32). Each kind has its own brand so that ids of
// different kinds cannot be mixed up (D59).
const Uuid = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)),
)

// A space: an event or a group. It owns people, roles and invites (D74).
export const SpaceId = Uuid.pipe(Schema.brand("SpaceId"))
export type SpaceId = typeof SpaceId.Type
export const LedgerId = Uuid.pipe(Schema.brand("LedgerId"))
export type LedgerId = typeof LedgerId.Type
export const MemberId = Uuid.pipe(Schema.brand("MemberId"))
export type MemberId = typeof MemberId.Type
export const EntryId = Uuid.pipe(Schema.brand("EntryId"))
export type EntryId = typeof EntryId.Type
export const CommandId = Uuid.pipe(Schema.brand("CommandId"))
export type CommandId = typeof CommandId.Type
// The length of a string in UTF-8 bytes, as OpenFGA and Postgres count it.
const utf8Bytes = (s: string): number => new TextEncoder().encode(s).length

// A user id comes from the sign-in provider, so it is not a UUID. It becomes
// the id of an OpenFGA object, `user:<id>`, which cannot hold ":", "#" or
// whitespace; and `user:*` means every user, so "*" is refused too. OpenFGA
// takes a user of at most 512 bytes of UTF-8, so the id has at most 507:
// 507 ASCII characters, but only 253 "é". Every other id that reaches
// OpenFGA is a UUID.
export const maxUserIdBytes = 512 - "user:".length
export const UserId = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^[^:#*\s]+$/),
    Schema.makeFilter((s: string) => utf8Bytes(s) <= maxUserIdBytes, {
      expected: `at most ${maxUserIdBytes} bytes of UTF-8`,
    }),
  ),
  Schema.brand("UserId"),
)
export type UserId = typeof UserId.Type
export const InviteId = Uuid.pipe(Schema.brand("InviteId"))
export type InviteId = typeof InviteId.Type
export const DraftId = Uuid.pipe(Schema.brand("DraftId"))
export type DraftId = typeof DraftId.Type
export const OrgId = Uuid.pipe(Schema.brand("OrgId"))
export type OrgId = typeof OrgId.Type
export const ReceiptId = Uuid.pipe(Schema.brand("ReceiptId"))
export type ReceiptId = typeof ReceiptId.Type
export const BankImportId = Uuid.pipe(Schema.brand("BankImportId"))
export type BankImportId = typeof BankImportId.Type

// UUIDv7 ids for new rows (D32, D55). Services take their ids from here, so
// tests can make them predictable.
export class Ids extends Context.Service<Ids, {
  readonly next: Effect.Effect<string>
}>()("egre/domain/Ids") {
  static readonly layer = Layer.succeed(Ids, {
    next: Effect.sync(() => uuidV7Unsafe()),
  })

  // Ids that count up from 1 in a fixed UUIDv7 shape:
  // 00000000-0000-7000-8000-000000000001, ...002 and so on.
  static readonly layerTest = Layer.effect(
    Ids,
    Effect.sync(() => {
      let n = 0
      return {
        next: Effect.sync(() => {
          n += 1
          return `00000000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`
        }),
      }
    }),
  )
}
