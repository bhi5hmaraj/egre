// The API as the web app calls it: plain fetch, same origin, with the
// sign-in session token as a Bearer token on every request (D79). The types
// are the JSON shapes of the routes in apps/api/src/Api.ts and
// apps/api/src/accountRoutes.ts, written by hand (TD35).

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

// An app role in one space (D46).
export type Role = "owner" | "admin" | "participant"

// GET /v1/spaces/{spaceId}/roles: each user with a role of their own (D82).
export interface RoleHolder {
  readonly userId: string
  readonly roles: ReadonlyArray<Role>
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

// GET /api/me: the signed-in person.
export interface SessionUser {
  readonly id: string
  readonly name: string
  readonly email: string
}

// GET /api/config: how people sign in. Clerk, or in tests a plain form.
export type SignInConfig =
  | { readonly kind: "clerk"; readonly publishableKey: string }
  | { readonly kind: "test" }

// A personal token for an agent (D52). `token` is only in the answer that
// made it.
export interface PersonalToken {
  readonly id: string
  readonly name: string
  readonly createdAt: string
}

// Where each request gets the session token: Clerk's getToken, or test
// mode's saved token. Set once the app knows how people sign in.
let tokenSource: () => Promise<string | null> = () => Promise.resolve(null)
export const setTokenSource = (source: () => Promise<string | null>): void => {
  tokenSource = source
}

// The Authorization header for the signed-in person, if any.
export const authHeaders = async (): Promise<Record<string, string>> => {
  const token = await tokenSource()
  return token === null ? {} : { authorization: `Bearer ${token}` }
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

// The error body of the API (a tagged error, or a message), in plain words.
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
  const headers: Record<string, string> = { accept: "application/json", ...(await authHeaders()) }
  if (body !== undefined) headers["content-type"] = "application/json"
  // A retried write returns the first result (D32).
  if (method !== "GET" && path.startsWith("/v1/")) headers["idempotency-key"] = newKey()
  const init: RequestInit = { method, headers, credentials: "same-origin" }
  if (body !== undefined) init.body = JSON.stringify(body)
  const response = await fetch(path, init)
  if (response.status === 204) return undefined as A
  const text = await response.text()
  const json: unknown = text === "" ? null : JSON.parse(text)
  if (!response.ok) throw new ApiError(plainWords(response.status, json), response.status)
  return json as A
}

const get = <A>(path: string) => request<A>("GET", path)
const post = <A>(path: string, body: unknown) => request<A>("POST", path, body)

export const api = {
  // Sign-in (D79): Clerk signs people in; the API knows them by their token.
  config: () => get<{ readonly signIn: SignInConfig }>("/api/config").then((c) => c.signIn),
  me: () => get<SessionUser>("/api/me"),
  // Test mode only: the server has this route only then.
  testSignIn: (email: string, name: string) =>
    post<{ readonly token: string; readonly userId: string }>("/api/test/sign-in", { email, name }),

  tokens: () => get<ReadonlyArray<PersonalToken>>("/api/tokens"),
  createToken: (name: string) => post<PersonalToken & { readonly token: string }>("/api/tokens", { name }),
  revokeToken: (id: string) => request<void>("DELETE", `/api/tokens/${id}`),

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
  // With an email, the person who signs in with it joins as this member (D81).
  addMember: (spaceId: string, handle: string, displayName: string, email: string | null) =>
    post<Member>(`/v1/spaces/${spaceId}/members`, { handle, displayName, email }),
  // Sets or clears the email of a member who has not joined (D81).
  setMemberEmail: (spaceId: string, memberId: string, email: string | null) =>
    request<Member>("PATCH", `/v1/spaces/${spaceId}/members/${memberId}`, { email }),
  roles: (spaceId: string) => get<ReadonlyArray<RoleHolder>>(`/v1/spaces/${spaceId}/roles`),
  // Makes a member who has joined the owner, an admin or only a participant (D82).
  setRole: (spaceId: string, memberId: string, role: Role) =>
    request<void>("PUT", `/v1/spaces/${spaceId}/members/${memberId}/role`, { role }),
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
