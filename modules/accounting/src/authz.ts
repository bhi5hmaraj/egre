// The accounting module's permissions in TypeScript (D76): the types of
// accounting.fga, and the tuples of entries, receipts and bank imports.
// spec/authz/harness.test.ts checks `AccountingRelations` against the file.
import { Authz, Grantee, LedgerRelations, type ObjectOf, type RelationTable, tuple, type TupleKey } from "@egre/authz"
import type { EntryId, LedgerId, MemberId, UserId } from "@egre/domain"
import { Effect } from "effect"
import type { BankImportId, ReceiptId } from "./values.ts"

// accounting.fga: what it adds to the core's space, and its own types. The
// ledger's list is in @egre/authz until the core commands stop naming
// ledgers (S5 of docs/plans/core-and-modules.md).
export const AccountingRelations = {
  space: ["finance"],
  ...LedgerRelations,
  entry: ["ledger", "spending_of", "party", "submitter", "can_view", "can_view_all_parties", "can_comment", "can_reverse"],
  receipt: ["ledger", "recipient", "can_view", "can_void"],
  bank_import: ["ledger", "uploader", "can_view", "can_review"],
} as const satisfies RelationTable

type AccountingObject<T extends keyof typeof AccountingRelations> = ObjectOf<typeof AccountingRelations, T>

export const AccountingObj = {
  entry: (id: EntryId): AccountingObject<"entry"> => ({ type: "entry", id }),
  receipt: (id: ReceiptId): AccountingObject<"receipt"> => ({ type: "receipt", id }),
  bankImport: (id: BankImportId): AccountingObject<"bank_import"> => ({ type: "bank_import", id }),
} as const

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
// outbox instead (D31); this is for tests and tools.
export const recordEntry = Effect.fn("Accounting.recordEntry")(function* (entry: EntryTuples) {
  const authz = yield* Authz
  yield* authz.write(AccountingTuples.entry(entry))
})
