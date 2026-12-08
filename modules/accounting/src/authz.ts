// The accounting module's permissions in TypeScript (D76): the types of
// accounting.fga, what it adds to the core's space, and the tuples of
// ledgers, entries, receipts and bank imports. spec/authz/harness.test.ts
// checks `AccountingRelations` against the file.
import { Authz, Grantee, type GranteeFor, type ObjectOf, type RelationTable, tuple, TupleCondition, type TupleKey } from "@egre/authz"
import type { EntryId, LedgerId, MemberId, Role, SpaceId, UserId } from "@egre/domain"
import { DateTime, Effect, Schema } from "effect"
import type { BankImportId, ReceiptId } from "./values.ts"

// accounting.fga: what it adds to the core's space, and its own types.
export const AccountingRelations = {
  space: ["finance", "ledger", "treasurer", "auditor"],
  ledger: [
    "space",
    // Roles
    "owner",
    "organizer",
    "participant",
    "treasurer",
    "auditor",
    // Visibility
    "summary_viewer",
    "expense_viewer",
    "member_detail_viewer",
    // Actions
    "can_view_summary",
    "can_view_expenses",
    "can_view_member_detail",
    "can_submit_expense",
    "can_approve_expense",
    "can_record_money",
    "can_change_visibility",
    "can_issue_receipt",
    "can_import_statement",
    "can_export_full",
  ],
  entry: ["ledger", "spending_of", "party", "submitter", "can_view", "can_view_all_parties", "can_comment", "can_reverse"],
  receipt: ["ledger", "recipient", "can_view", "can_void"],
  bank_import: ["ledger", "uploader", "can_view", "can_review"],
} as const satisfies RelationTable

type AccountingObject<T extends keyof typeof AccountingRelations> = ObjectOf<typeof AccountingRelations, T>

export const AccountingObj = {
  ledger: (id: LedgerId): AccountingObject<"ledger"> => ({ type: "ledger", id }),
  entry: (id: EntryId): AccountingObject<"entry"> => ({ type: "entry", id }),
  receipt: (id: ReceiptId): AccountingObject<"receipt"> => ({ type: "receipt", id }),
  bankImport: (id: BankImportId): AccountingObject<"bank_import"> => ({ type: "bank_import", id }),
} as const

// The roles accounting adds to a space, as the command log lists them (D50):
// a ledger's, read on its space (accounting.fga, `extend type space`).
export const accountingRoles = ["treasurer", "auditor"] as const

// The roles given on a ledger itself. It reads the others from its space.
export const LedgerRole = Schema.Literals(accountingRoles)
export type LedgerRole = typeof LedgerRole.Type

// The app roles (D46) that held roles amount to: what a screen shows. An
// admin organizes the space and keeps its books; an owner is not listed as
// admin as well.
export const appRolesOf = (held: ReadonlyArray<string>): ReadonlyArray<Role> => [
  ...(held.includes("owner")
    ? ["owner" as const]
    : held.includes("organizer") && held.includes("treasurer")
    ? ["admin" as const]
    : []),
  ...(held.includes("participant") ? ["participant" as const] : []),
]

// Visibility switches the owner turns on by writing a tuple (docs/authz.md).
export const VisibilityGrant = Schema.Literals([
  // Totals only, without the expense lines (D16, D6).
  "participants_see_summary",
  "participants_see_expenses",
  "participants_see_member_detail",
  "organizers_see_member_detail",
  "public_summary",
])
export type VisibilityGrant = typeof VisibilityGrant.Type

// A new ledger's visibility, by the kind of its space.
export const VisibilityPolicy = {
  // Participants see expenses but not member detail (D16, D6).
  event: ["participants_see_expenses"],
  // Members of a group see each other's detail (D15).
  group: ["participants_see_expenses", "participants_see_member_detail"],
} as const satisfies Record<string, ReadonlyArray<VisibilityGrant>>

// What the tuples of a posted entry need.
export interface EntryTuples {
  readonly id: EntryId
  readonly ledgerId: LedgerId
  // Spends money or brings it in from outside, so expense viewers see it.
  readonly spending: boolean
  // The members with a posting on the entry.
  readonly parties: ReadonlyArray<MemberId>
  readonly submitter?: UserId | undefined
}

export const AccountingTuples = {
  // The ledger keeps the books of its space and reads the space's roles; the
  // space links back, so its roles include the ledger's.
  ledgerInSpace: (ledger: LedgerId, space: SpaceId): ReadonlyArray<TupleKey> => [
    tuple(`space:${space}`, "space", AccountingObj.ledger(ledger)),
    tuple<ObjectOf<typeof AccountingRelations, "space">>(`ledger:${ledger}`, "ledger", { type: "space", id: space }),
  ],

  // One role given on the ledger itself. Auditors with an end date use
  // `auditor`.
  ledgerRole: <R extends LedgerRole>(ledger: LedgerId, role: R, grantee: GranteeFor<"owner">): ReadonlyArray<TupleKey> => [
    tuple(Grantee.render(grantee), role, AccountingObj.ledger(ledger)),
  ],

  // An auditor whose access ends at `expiresAt`, if given.
  auditor: (ledger: LedgerId, user: UserId, expiresAt?: DateTime.DateTime): ReadonlyArray<TupleKey> => [
    tuple(
      `user:${user}`,
      "auditor",
      AccountingObj.ledger(ledger),
      expiresAt === undefined
        ? undefined
        : new TupleCondition({ name: "before_expiry", context: { expires_at: DateTime.formatIso(expiresAt) } }),
    ),
  ],

  visibility: (ledger: LedgerId, grants: ReadonlyArray<VisibilityGrant>): ReadonlyArray<TupleKey> =>
    [...new Set(grants)].map((grant) => {
      const object = AccountingObj.ledger(ledger)
      switch (grant) {
        case "participants_see_summary":
          return tuple(`ledger:${ledger}#participant`, "summary_viewer", object)
        case "participants_see_expenses":
          return tuple(`ledger:${ledger}#participant`, "expense_viewer", object)
        case "participants_see_member_detail":
          return tuple(`ledger:${ledger}#participant`, "member_detail_viewer", object)
        case "organizers_see_member_detail":
          return tuple(`ledger:${ledger}#organizer`, "member_detail_viewer", object)
        case "public_summary":
          return tuple("user:*", "summary_viewer", object)
      }
    }),

  // The tuples for a posted entry.
  entry: (entry: EntryTuples): ReadonlyArray<TupleKey> => {
    const object = AccountingObj.entry(entry.id)
    const parties = [...new Set(entry.parties)]
    return [
      tuple(`ledger:${entry.ledgerId}`, "ledger", object),
      ...(entry.spending ? [tuple(`ledger:${entry.ledgerId}`, "spending_of", object)] : []),
      ...parties.map((m) => tuple(`member:${m}#user`, "party", object)),
      ...(entry.submitter === undefined ? [] : [tuple(`user:${entry.submitter}`, "submitter", object)]),
    ]
  },

  // One party on an entry.
  party: (entry: EntryId, grantee: Grantee): ReadonlyArray<TupleKey> => [
    tuple(Grantee.render(grantee), "party", AccountingObj.entry(entry)),
  ],

  receipt: (receipt: {
    readonly id: ReceiptId
    readonly ledgerId: LedgerId
    readonly recipient: MemberId
  }): ReadonlyArray<TupleKey> => [
    tuple(`ledger:${receipt.ledgerId}`, "ledger", AccountingObj.receipt(receipt.id)),
    tuple(`member:${receipt.recipient}#user`, "recipient", AccountingObj.receipt(receipt.id)),
  ],

  bankImport: (bankImport: {
    readonly id: BankImportId
    readonly ledgerId: LedgerId
    readonly uploader: UserId
  }): ReadonlyArray<TupleKey> => [
    tuple(`ledger:${bankImport.ledgerId}`, "ledger", AccountingObj.bankImport(bankImport.id)),
    tuple(`user:${bankImport.uploader}`, "uploader", AccountingObj.bankImport(bankImport.id)),
  ],
} as const

// Write a posted entry's tuples now. The money commands queue them in the
// outbox instead (D31); these are for tests and tools.
export const recordEntry = Effect.fn("Accounting.recordEntry")(function* (entry: EntryTuples) {
  const authz = yield* Authz
  yield* authz.write(AccountingTuples.entry(entry))
})

// Turn visibility switches on or off for a ledger.
export const setVisibility = Effect.fn("Accounting.setVisibility")(function* (
  ledger: LedgerId,
  grants: ReadonlyArray<VisibilityGrant>,
) {
  const authz = yield* Authz
  yield* authz.write(AccountingTuples.visibility(ledger, grants))
})
export const clearVisibility = Effect.fn("Accounting.clearVisibility")(function* (
  ledger: LedgerId,
  grants: ReadonlyArray<VisibilityGrant>,
) {
  const authz = yield* Authz
  yield* authz.delete(AccountingTuples.visibility(ledger, grants))
})
