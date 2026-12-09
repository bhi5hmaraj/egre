// The state of the reference model (D63): what Egre holds after a sequence of
// commands, as plain data. The model keeps the ids the real system assigned,
// so the two can be compared field by field.
import type { DraftFields, DraftStatus, EntryKind, EntrySeq, EntrySource, ImportStatus, Posting } from "@egre/accounting"
import type { Actor, CalendarDate, EntryId, InviteKind, SpaceKind } from "@egre/domain"

// An event or a group: its people, roles and invites (D74).
export interface Space {
  readonly id: string
  readonly kind: SpaceKind
  readonly slug: string
  readonly name: string
}

// A module a space has turned on (D76).
export interface SpaceModule {
  readonly spaceId: string
  readonly module: string
}

// The books of one space, once accounting is on in it: turning it on runs
// ledger.open, nested.
export interface Ledger {
  readonly id: string
  readonly spaceId: string
}

// A person's place in one space (D47, D74).
export interface Member {
  readonly id: string
  readonly spaceId: string
  readonly handle: string
  readonly displayName: string
  readonly email: string | null
  // Set when the member is claimed (D47).
  readonly userId: string | null
}

export interface Entry {
  readonly id: EntryId
  readonly ledgerId: string
  readonly seq: EntrySeq
  readonly date: CalendarDate
  readonly kind: EntryKind
  readonly payee: string
  readonly memo: string
  readonly postings: ReadonlyArray<Posting>
  readonly reversesId: EntryId | null
  readonly reason: string | null
  readonly source: EntrySource
  readonly sourceRef: string | null
  // D51: the person who posted it has their own member among its parties.
  readonly selfApproved: boolean
  // The user who posted it, if a person did.
  readonly submitter: string | null
}

// An uploaded file (D9). The model keeps its hash, not its bytes.
export interface Import {
  readonly id: string
  readonly ledgerId: string
  readonly filename: string
  readonly kind: string
  readonly sha256: string
  readonly uploadedBy: string
  readonly status: ImportStatus
  readonly error: string | null
  readonly droppedRows: number
}

// Money waiting for a person (D39).
export interface Draft {
  readonly id: string
  readonly ledgerId: string
  readonly importId: string | null
  readonly status: DraftStatus
  readonly version: number
  readonly fields: DraftFields
  readonly counterparty: string
  readonly confidence: number | null
  readonly entryId: string | null
}

export interface Invite {
  readonly id: string
  readonly spaceId: string
  readonly kind: InviteKind
  readonly memberId: string | null
  readonly email: string | null
  readonly token: string
  readonly expiresAt: number
  readonly revoked: boolean
  readonly claimedBy: string | null
}

// The app roles (D46) given straight to a user in a space. A participant may
// also hold the role through a member they claimed; that is read from the
// members.
export type AppRole = "owner" | "admin" | "participant"
export interface Grant {
  readonly spaceId: string
  readonly userId: string
  readonly role: AppRole
}

// One command log row, as a caller of `command.history` sees it (D38, D50, D51).
export interface LogRow {
  readonly name: string
  // The module that owns the command; null for the core's (D76).
  readonly module: string | null
  readonly spaceId: string | null
  readonly actor: Actor
  readonly roles: ReadonlyArray<string>
  readonly status: "succeeded" | "failed"
  readonly error: string | null
  readonly selfApproved: boolean
  // Run by another command through dispatch, in its transaction (D76).
  readonly nested: boolean
}

// A row change a command leaves in a mutable table (D40).
export interface RowChange {
  readonly table: "spaces" | "accounting.ledgers" | "members" | "invites" | "accounting.imports" | "accounting.drafts"
  readonly op: "INSERT" | "UPDATE"
  readonly rowId: string
}

export interface State {
  // The clock, in milliseconds: invites expire against it.
  readonly now: number
  readonly spaces: ReadonlyArray<Space>
  readonly modules: ReadonlyArray<SpaceModule>
  readonly ledgers: ReadonlyArray<Ledger>
  readonly members: ReadonlyArray<Member>
  readonly entries: ReadonlyArray<Entry>
  readonly invites: ReadonlyArray<Invite>
  readonly imports: ReadonlyArray<Import>
  readonly drafts: ReadonlyArray<Draft>
  readonly grants: ReadonlyArray<Grant>
  // Every write command, in order, succeeded or failed.
  readonly log: ReadonlyArray<LogRow>
}

export const emptyState = (now: number): State => ({
  now,
  spaces: [],
  modules: [],
  ledgers: [],
  members: [],
  entries: [],
  invites: [],
  imports: [],
  drafts: [],
  grants: [],
  log: [],
})

export const userOf = (actor: Actor): string | null =>
  actor._tag === "user" ? actor.userId : actor._tag === "agent" ? actor.onBehalfOf : null

// The modules a space has turned on, in order.
export const modulesOn = (s: State, spaceId: string): ReadonlyArray<string> =>
  s.modules.filter((m) => m.spaceId === spaceId).map((m) => m.module)

export const membersIn = (s: State, spaceId: string | undefined): ReadonlyArray<Member> =>
  s.members.filter((m) => m.spaceId === spaceId)

// The space whose books a ledger keeps; undefined for a ledger that does not
// exist.
export const spaceOf = (s: State, ledgerId: string): string | undefined =>
  s.ledgers.find((l) => l.id === ledgerId)?.spaceId

export const ledgerOf = (s: State, spaceId: string): string | undefined =>
  s.ledgers.find((l) => l.spaceId === spaceId)?.id

export const entriesIn = (s: State, ledgerId: string): ReadonlyArray<Entry> =>
  s.entries.filter((e) => e.ledgerId === ledgerId)
