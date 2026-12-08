// The API as the web app calls it: plain fetch, same origin, so the Better
// Auth session cookie goes with every request. The types are the JSON shapes
// of the routes in apps/api/src/Api.ts, written by hand (TD35).

export type SpaceKind = "event" | "group"

export interface Space {
  readonly id: string
  readonly orgId: string
  readonly kind: SpaceKind
  readonly slug: string
  readonly name: string
  readonly status: string
}

export interface Ledger {
  readonly id: string
  readonly spaceId: string
  readonly currency: "INR"
  readonly status: "open" | "closed"
}

// GET /v1/spaces and GET /v1/spaces/{spaceId}.
export interface SpaceDetails {
  readonly space: Space
  readonly roles: ReadonlyArray<string>
  readonly modules: { readonly accounting?: Ledger }
}

export interface Member {
  readonly id: string
  readonly spaceId: string
  readonly handle: string
  readonly displayName: string
  readonly email: string | null
  readonly userId: string | null
}

export interface MemberRef {
  readonly id: string
  readonly handle: string
}

export interface Posting {
  readonly account: string
  readonly amount: number
  readonly memberId: string | null
}

export interface Entry {
  readonly id: string
  readonly seq: number
  readonly date: string
  readonly kind: string
  readonly payee: string
  readonly memo: string
  readonly postings: ReadonlyArray<Posting>
  readonly reversesId: string | null
  readonly reason: string | null
}

export interface Balances {
  readonly accounts: ReadonlyArray<{ readonly account: string; readonly amount: number }>
  readonly members: ReadonlyArray<{ readonly memberId: string; readonly account: string; readonly amount: number }>
  readonly settlements: ReadonlyArray<{ readonly from: string; readonly to: string; readonly amount: number }>
}

// GET /v1/ledgers/{ledgerId}/insights: the numbers behind the charts, summed
// from the posted entries (records.ts, Insights). All amounts in paise.
export interface Insights {
  readonly entries: number
  readonly moneyIn: ReadonlyArray<{ readonly source: string; readonly amount: number }>
  readonly spending: ReadonlyArray<{ readonly category: string; readonly amount: number }>
  readonly held: { readonly bank: number; readonly cash: number }
  readonly owedByMembers: number
  readonly other: number
  readonly totals: { readonly moneyIn: number; readonly spent: number; readonly left: number }
  readonly overTime: {
    readonly unit: "day" | "week"
    readonly points: ReadonlyArray<{ readonly from: string; readonly amount: number }>
  }
  readonly members: ReadonlyArray<{
    readonly memberId: string
    readonly paid: number
    readonly share: number
    readonly net: number
  }>
}

export type Actor =
  | { readonly _tag: "user"; readonly userId: string }
  | { readonly _tag: "agent"; readonly agentId: string; readonly onBehalfOf: string }
  | { readonly _tag: "system" }

export interface HistoryRow {
  readonly id: string
  readonly name: string
  readonly actor: Actor
  readonly input: unknown
  readonly status: "succeeded" | "failed"
  readonly startedAt: string
  readonly parentId: string | null
}

// What the forms send to entry.record: an expense one member paid for,
// split among members by weight (EntryForm "spend+split").
export interface ExpenseForm {
  readonly _tag: "spend+split"
  readonly date: string
  readonly payee: string
  readonly memo: string
  readonly source: "manual"
  readonly sourceRef: null
  readonly amount: number
  readonly category: string
  readonly subcategory: null
  readonly paidBy: { readonly _tag: "Fronted"; readonly member: MemberRef }
  readonly among: ReadonlyArray<{ readonly member: MemberRef; readonly weight: number }>
}

export interface SessionUser {
  readonly id: string
  readonly name: string
  readonly email: string
}

// A failure, in words a person can act on.
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

// The fields of a request, as people know them.
const fieldNames: Record<string, string> = {
  handle: "The handle",
  displayName: "The name",
  name: "The name",
  slug: "The short name",
  amount: "The amount",
  payee: "What it was for",
  category: "The category",
  date: "The date",
  among: "The split",
  weight: "A share",
  reason: "The reason",
  email: "The email",
  token: "The invite",
}

// "Expected ... at ["form"]["amount"]" -> the last field named.
const fieldOf = (message: string): string | undefined => {
  const path = /at \[(.*)\]\s*$/m.exec(message)?.[1]
  const names = [...(path ?? message).matchAll(/"([A-Za-z]+)"/g)].map((m) => m[1]!)
  return names.reverse().find((name) => fieldNames[name] !== undefined)
}

const invalidInput = (message: string): string => {
  const field = fieldOf(message)
  if (field === "handle") return "A handle is lowercase letters, digits and dashes, such as ravi or meera-k."
  if (field === undefined) return `That was not accepted: ${message.split("\n")[0]}`
  return `${fieldNames[field]} is not valid.`
}

const inviteProblems: Record<string, string> = {
  expired: "This invite has expired. Ask for a new one.",
  revoked: "This invite was revoked. Ask for a new one.",
  claimed: "This invite was already used.",
  unknown: "This invite link is not valid.",
}

// The error body of the API (a tagged error) or of Better Auth (a message),
// in plain words.
export const plainWords = (status: number, body: unknown): string => {
  const error = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>
  const message = typeof error.message === "string" ? error.message : undefined
  switch (error._tag) {
    case "Unauthenticated":
      return "Please sign in again."
    case "Forbidden":
      return "You are not allowed to do that here."
    case "NotFound":
      return `That ${String(error.resource ?? "thing")} was not found.`
    case "Conflict":
      return message ?? "That clashes with something that exists already."
    case "IdempotencyConflict":
      return "That was sent twice with different details. Try again."
    case "InvalidInput":
      return invalidInput(message ?? "")
    case "InvalidEntry":
      return message ?? "The entry is not valid."
    case "Unbalanced":
      return "The amounts do not add up."
    case "PeriodClosed":
      return "These books are closed."
    case "InviteUnusable":
      return inviteProblems[String(error.reason)] ?? inviteProblems.unknown!
  }
  if (message !== undefined) return message
  if (status === 401) return "Please sign in again."
  if (status === 429) return "Too many tries. Wait a minute and try again."
  return `Something went wrong (${status}). Try again.`
}

export const newKey = (): string =>
  typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`

export const request = async <A>(method: string, path: string, body?: unknown): Promise<A> => {
  const headers: Record<string, string> = { accept: "application/json" }
  if (body !== undefined) headers["content-type"] = "application/json"
  // A retried write returns the first result (D32).
  if (method !== "GET" && path.startsWith("/v1/")) headers["idempotency-key"] = newKey()
  const init: RequestInit = { method, headers, credentials: "same-origin" }
  if (body !== undefined) init.body = JSON.stringify(body)
  const response = await fetch(path, init)
  const text = await response.text()
  const json: unknown = text === "" ? null : JSON.parse(text)
  if (!response.ok) throw new ApiError(plainWords(response.status, json), response.status)
  return json as A
}

const get = <A>(path: string) => request<A>("GET", path)
const post = <A>(path: string, body: unknown) => request<A>("POST", path, body)

export const api = {
  // Better Auth (D52, D77): email and password, nothing else.
  session: () =>
    get<{ readonly user: SessionUser } | null>("/api/auth/get-session").then((s) => s?.user ?? null),
  signUp: (name: string, email: string, password: string) =>
    post<{ readonly user: SessionUser }>("/api/auth/sign-up/email", { name, email, password }),
  signIn: (email: string, password: string) =>
    post<{ readonly user: SessionUser }>("/api/auth/sign-in/email", { email, password }),
  signOut: () => post<unknown>("/api/auth/sign-out", {}),

  spaces: () => get<ReadonlyArray<SpaceDetails>>("/v1/spaces"),
  space: (spaceId: string) => get<SpaceDetails>(`/v1/spaces/${spaceId}`),
  createSpace: (input: {
    readonly kind: SpaceKind
    readonly slug: string
    readonly name: string
    readonly handle: string
    readonly displayName: string
  }) => post<{ readonly space: Space; readonly member: Member; readonly modules: { readonly accounting?: Ledger } }>(
    "/v1/spaces",
    input,
  ),
  members: (spaceId: string) => get<ReadonlyArray<Member>>(`/v1/spaces/${spaceId}/members`),
  addMember: (spaceId: string, handle: string, displayName: string) =>
    post<Member>(`/v1/spaces/${spaceId}/members`, { handle, displayName, email: null }),
  history: (spaceId: string) => get<ReadonlyArray<HistoryRow>>(`/v1/spaces/${spaceId}/history?limit=100`),
  invite: (spaceId: string, memberId: string, email: string | null) =>
    post<{ readonly inviteId: string; readonly token: string }>(`/v1/spaces/${spaceId}/invites`, {
      kind: "member",
      memberId,
      email,
    }),
  claim: (token: string) =>
    post<{ readonly spaceId: string; readonly memberId: string | null }>("/v1/invites/claims", { token }),

  entries: (ledgerId: string) => get<ReadonlyArray<Entry>>(`/v1/ledgers/${ledgerId}/entries`),
  balances: (ledgerId: string) => get<Balances>(`/v1/ledgers/${ledgerId}/balances`),
  insights: (ledgerId: string) => get<Insights>(`/v1/ledgers/${ledgerId}/insights`),
  journal: (ledgerId: string) => get<{ readonly journal: string }>(`/v1/ledgers/${ledgerId}/journal`),
  record: (ledgerId: string, form: ExpenseForm) => post<Entry>(`/v1/ledgers/${ledgerId}/entries`, { form }),
  reverse: (ledgerId: string, entryId: string, reason: string) =>
    post<Entry>(`/v1/ledgers/${ledgerId}/entries/${entryId}/reversal`, { reason }),
}

// A name as a slug or handle: "Meera K." -> "meera-k". Empty when nothing
// is left.
export const slugify = (text: string): string =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "")
