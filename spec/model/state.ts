// The state of the reference model (D63): what Egre holds after a sequence of
// commands, as plain data. The model keeps the ids the real system assigned,
// so the two can be compared field by field.
import type { EntryKind, EntrySeq, EntrySource, Posting } from "@egre/accounting"
import type { Actor, CalendarDate, EntryId, InviteKind } from "@egre/domain"

// An event's ledger, with the space it belongs to (D74). The slug and name
// are the space's.
export interface Ledger {
  readonly id: string
  readonly spaceId: string
  readonly slug: string
  readonly name: string
}

// A member belongs to a space (D74). The model also keeps the ledger of that
// space, as the commands still take one (the S4 bridge).
export interface Member {
  readonly id: string
  readonly ledgerId: string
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

export interface Invite {
  readonly id: string
  readonly ledgerId: string
  readonly kind: InviteKind
  readonly memberId: string | null
  readonly email: string | null
  readonly token: string
  readonly expiresAt: number
  readonly revoked: boolean
  readonly claimedBy: string | null
}

// The app roles (D46) given straight to a user. A participant may also hold
// the role through a member they claimed; that is read from the members.
export type AppRole = "owner" | "admin" | "participant"
export interface Grant {
  readonly ledgerId: string
  readonly userId: string
  readonly role: AppRole
}

// One command log row, as a caller of `command.history` sees it (D38, D50, D51).
export interface LogRow {
  readonly name: string
  readonly ledgerId: string | null
  readonly actor: Actor
  readonly roles: ReadonlyArray<string>
  readonly status: "succeeded" | "failed"
  readonly error: string | null
  readonly selfApproved: boolean
}

// A row change a command leaves in a mutable table (D40).
export interface RowChange {
  readonly table: "spaces" | "accounting.ledgers" | "members" | "invites"
  readonly op: "INSERT" | "UPDATE"
  readonly rowId: string
}

export interface State {
  // The clock, in milliseconds: invites expire against it.
  readonly now: number
  readonly ledgers: ReadonlyArray<Ledger>
  readonly members: ReadonlyArray<Member>
  readonly entries: ReadonlyArray<Entry>
  readonly invites: ReadonlyArray<Invite>
  readonly grants: ReadonlyArray<Grant>
  // Every write command, in order, succeeded or failed.
  readonly log: ReadonlyArray<LogRow>
}

export const emptyState = (now: number): State => ({
  now,
  ledgers: [],
  members: [],
  entries: [],
  invites: [],
  grants: [],
  log: [],
})

export const userOf = (actor: Actor): string | null =>
  actor._tag === "user" ? actor.userId : actor._tag === "agent" ? actor.onBehalfOf : null

export const membersIn = (s: State, ledgerId: string): ReadonlyArray<Member> =>
  s.members.filter((m) => m.ledgerId === ledgerId)

export const entriesIn = (s: State, ledgerId: string): ReadonlyArray<Entry> =>
  s.entries.filter((e) => e.ledgerId === ledgerId)
