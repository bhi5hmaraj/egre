// The HTTP edge through the typed client, against the real server, test
// mode's sign-in with users on Postgres, and the fake Dispatcher (D19, D32,
// D36, D54, D79).
import { EntryForm, InvalidEntry, PeriodClosed, Unbalanced } from "@egre/accounting"
import { assert, describe, layer } from "@effect/vitest"
import {
  Conflict,
  Email,
  Forbidden,
  Handle,
  IdempotencyConflict,
  InvalidInput,
  InviteUnusable,
  LedgerId,
  ModuleId,
  NotFound,
  Slug,
  StaleVersion,
  Unauthenticated,
  UserActor,
  UserId,
} from "@egre/domain"
import { Effect, Schema } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { FakeDispatcher } from "../../apps/api/test-support/FakeDispatcher.ts"
import { EdgeTest } from "../../apps/api/test-support/harness.ts"

let users = 0

// A new user, signed in: the session token.
const newUser = Effect.gen(function* () {
  users += 1
  const { token } = yield* EdgeTest.signIn(`organizer${users}@example.com`, `Organizer ${users}`)
  return token
})

const lastCall = Effect.gen(function* () {
  const calls = yield* (yield* FakeDispatcher).calls
  return calls.at(-1)!
})

const rawGet = (path: string, token?: string) =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient
    return yield* http.execute(
      HttpClientRequest.get(path).pipe(
        token === undefined ? (r) => r : HttpClientRequest.bearerToken(token),
      ),
    )
  })

const retreat = {
  kind: "event",
  slug: Slug.make("retreat-2026"),
  name: "Retreat 2026",
  handle: Handle.make("asha"),
  displayName: "Asha",
} as const

layer(EdgeTest.layer)("HTTP edge", (it) => {
  describe("sign-in (D79)", () => {
    it.effect("a session token reaches dispatch as UserActor, and the same email is the same user", () =>
      Effect.gen(function* () {
        const first = yield* EdgeTest.signIn("asha@example.com", "Asha")
        const client = yield* EdgeTest.client(first.token)
        const created = yield* client.spaces.create({ headers: {}, payload: retreat })
        assert.strictEqual(created.space.slug, "retreat-2026")

        const call = yield* lastCall
        assert.strictEqual(call.name, "space.create")
        assert.deepStrictEqual(call.actor, new UserActor({ userId: first.userId }))

        // A second sign-in, in any case, is the same Egre user.
        const again = yield* EdgeTest.signIn("Asha@Example.com", "Asha R")
        assert.notStrictEqual(again.token, first.token)
        assert.strictEqual(again.userId, first.userId)
        const someoneElse = yield* EdgeTest.signIn("meera@example.com", "Meera")
        assert.notStrictEqual(someoneElse.userId, first.userId)
      }))

    it.effect("GET /api/me shows the signed-in person, and needs a session", () =>
      Effect.gen(function* () {
        const { token, userId } = yield* EdgeTest.signIn("kiran@example.com", "Kiran")
        const response = yield* rawGet("/api/me", token)
        assert.strictEqual(response.status, 200)
        assert.deepStrictEqual(yield* response.json, { id: userId, email: "kiran@example.com", name: "Kiran" })
        assert.strictEqual((yield* rawGet("/api/me")).status, 401)
        assert.strictEqual((yield* rawGet("/api/me", "test_session_forged")).status, 401)
      }))

    it.effect("GET /api/config tells the web app to use test sign-in, without a session", () =>
      Effect.gen(function* () {
        const response = yield* rawGet("/api/config")
        assert.strictEqual(response.status, 200)
        assert.deepStrictEqual(yield* response.json, { signIn: { kind: "test" } })
      }))

    it.effect("test sign-in refuses a bad email or an empty name", () =>
      Effect.gen(function* () {
        assert.strictEqual((yield* EdgeTest.postJson("/api/test/sign-in", { email: "nope", name: "Nope" })).status, 422)
        assert.strictEqual((yield* EdgeTest.postJson("/api/test/sign-in", { email: "a@example.com", name: "" })).status, 422)
      }))

    it.effect("answers 401 Unauthenticated without a session, and dispatch is not called", () =>
      Effect.gen(function* () {
        const before = (yield* (yield* FakeDispatcher).calls).length
        const ledgerId = LedgerId.make("00000000-0000-7000-8000-000000000001")

        const response = yield* rawGet(`/v1/ledgers/${ledgerId}/balances`)
        assert.strictEqual(response.status, 401)
        const forged = yield* rawGet(`/v1/ledgers/${ledgerId}/balances`, "test_session_forged")
        assert.strictEqual(forged.status, 401)
        // A personal token is for MCP, not for the API.
        const { token: personal } = yield* EdgeTest.createToken(yield* newUser)
        assert.strictEqual((yield* rawGet(`/v1/ledgers/${ledgerId}/balances`, personal)).status, 401)
        // A session sent as a cookie is not read.
        const session = yield* newUser
        const http = yield* HttpClient.HttpClient
        const asCookie = yield* http.execute(
          HttpClientRequest.get(`/v1/ledgers/${ledgerId}/balances`).pipe(
            HttpClientRequest.setHeader("cookie", `__session=${session}`),
          ),
        )
        assert.strictEqual(asCookie.status, 401)

        const client = yield* EdgeTest.client()
        const error = yield* client.ledgers.balances({ params: { ledgerId } }).pipe(Effect.flip)
        assert.strictEqual(error._tag, "Unauthenticated")

        assert.strictEqual((yield* (yield* FakeDispatcher).calls).length, before)
      }))
  })

  describe("errors (D54)", () => {
    // The statuses come from the requirement, one per error.
    const cases = [
      [new Forbidden({ action: "can_view_summary", object: "ledger:x" }), 403],
      [new NotFound({ resource: "ledger", id: "x" }), 404],
      [new InvalidInput({ message: "bad" }), 422],
      [new InvalidEntry({ message: "bad" }), 422],
      [new Unbalanced({ sum: 1 }), 422],
      [new Conflict({ message: "taken" }), 409],
      [new IdempotencyConflict({ key: "k" }), 409],
      [new StaleVersion({ resource: "draft", id: "x" }), 409],
      [new PeriodClosed({ ledgerId: "x" }), 409],
      [new Unauthenticated(), 401],
      [new InviteUnusable({ reason: "expired" }), 410],
    ] as const

    it.effect("maps each domain error to its status, and the typed client decodes it back", () =>
      Effect.gen(function* () {
        const fake = yield* FakeDispatcher
        const session = yield* newUser
        const client = yield* EdgeTest.client(session)
        const ledgerId = LedgerId.make("00000000-0000-7000-8000-000000000002")
        for (const [error, status] of cases) {
          yield* fake.failNext(error)
          const response = yield* rawGet(`/v1/ledgers/${ledgerId}/balances`, session)
          assert.strictEqual(response.status, status, error._tag)

          yield* fake.failNext(error)
          const decoded = yield* client.ledgers.balances({ params: { ledgerId } }).pipe(Effect.flip)
          assert.deepStrictEqual(decoded, error)
        }
      }))

    it.effect("maps the core's errors on a people route, where a module's error is a bug (D76)", () =>
      Effect.gen(function* () {
        const fake = yield* FakeDispatcher
        const session = yield* newUser
        const spaceId = "00000000-0000-7000-8000-000000000004"
        for (const [error, status] of cases) {
          yield* fake.failNext(error)
          const response = yield* rawGet(`/v1/spaces/${spaceId}/members`, session)
          // A core command never fails with accounting's errors, so the
          // people routes do not declare them.
          const moneyError = error._tag === "InvalidEntry" || error._tag === "Unbalanced" || error._tag === "PeriodClosed"
          assert.strictEqual(response.status, moneyError ? 500 : status, error._tag)
        }
      }))

    it.effect("turns any other failure into a 500 without detail", () =>
      Effect.gen(function* () {
        const fake = yield* FakeDispatcher
        const session = yield* newUser
        yield* fake.failNext(new Error("database on fire"))
        const response = yield* rawGet("/v1/ledgers/00000000-0000-7000-8000-000000000003/balances", session)
        assert.strictEqual(response.status, 500)
        assert.notInclude(yield* response.text, "database on fire")
      }))

    it.effect("refuses input that fails the command's schema before dispatch", () =>
      Effect.gen(function* () {
        const session = yield* newUser
        const before = (yield* (yield* FakeDispatcher).calls).length
        const response = yield* rawGet("/v1/ledgers/not-a-uuid/balances", session)
        assert.strictEqual(response.status, 422)
        assert.strictEqual(((yield* response.json) as { readonly _tag: string })._tag, "InvalidInput")
        assert.strictEqual((yield* (yield* FakeDispatcher).calls).length, before)
      }))
  })

  describe("Idempotency-Key (D32)", () => {
    it.effect("passes the header to dispatch, and nothing when it is absent", () =>
      Effect.gen(function* () {
        const session = yield* newUser
        const client = yield* EdgeTest.client(session)
        const { space } = yield* client.spaces.create({ headers: { "idempotency-key": "create-1" }, payload: retreat })
        assert.deepStrictEqual((yield* lastCall).options, { idempotencyKey: "create-1" })

        const http = yield* HttpClient.HttpClient
        const response = yield* http.execute(
          HttpClientRequest.post(`/v1/spaces/${space.id}/members`).pipe(
            HttpClientRequest.bearerToken(session),
            HttpClientRequest.setHeader("Idempotency-Key", "add-ravi-1"),
            HttpClientRequest.bodyJsonUnsafe({ handle: "ravi", displayName: "Ravi", email: null }),
          ),
        )
        assert.strictEqual(response.status, 200)
        assert.strictEqual((yield* lastCall).name, "member.add")
        assert.deepStrictEqual((yield* lastCall).options, { idempotencyKey: "add-ravi-1" })

        yield* client.members.add({
          params: { spaceId: space.id },
          headers: {},
          payload: { handle: Handle.make("kiran"), displayName: "Kiran", email: null },
        })
        assert.strictEqual((yield* lastCall).options, undefined)
      }))
  })

  describe("routes (D36)", () => {
    it.effect("reconciles a retreat: each route runs exactly its one command", () =>
      Effect.gen(function* () {
        const fake = yield* FakeDispatcher
        const session = yield* newUser
        const client = yield* EdgeTest.client(session)
        const start = (yield* fake.calls).length

        const createdBooks = yield* client.spaces.create({ headers: {}, payload: retreat })
        const { space: created, member: asha } = createdBooks
        const spaceId = created.id
        const space = { spaceId }
        // The books open with the space (D76); modules.enable still reaches
        // its one command. ledger.open has no route of its own.
        assert.strictEqual(createdBooks.modules.accounting?.spaceId, spaceId)
        const ledger = createdBooks.modules.accounting!
        assert.strictEqual(ledger.spaceId, spaceId)
        const enabled = yield* client.modules.enable({
          params: space,
          headers: {},
          payload: { module: ModuleId.make("accounting") },
        })
        assert.strictEqual(enabled.accounting?.spaceId, spaceId)
        const ledgerId = ledger.id
        const params = { ledgerId }
        const ravi = yield* client.members.add({
          params: space,
          headers: {},
          payload: { handle: Handle.make("ravi"), displayName: "Ravi", email: null },
        })
        const withEmail = yield* client.members.update({
          params: { spaceId, memberId: ravi.id },
          headers: {},
          payload: { email: Email.make("ravi@example.com") },
        })
        assert.strictEqual(withEmail.email, "ravi@example.com")
        const members = yield* client.members.list({ params: space })
        assert.deepStrictEqual(members.map((m) => m.handle), ["asha", "ravi"])

        const meera = UserId.make("meera")
        yield* client.roles.grant({ params: space, headers: {}, payload: { userId: meera, role: "admin" } })
        yield* client.roles.revoke({ params: { spaceId, userId: meera, role: "admin" }, headers: {} })
        // D82: the People tab sets a member's role and lists who holds one.
        yield* client.roles.set({ params: { spaceId, memberId: ravi.id }, headers: {}, payload: { role: "admin" } })
        const holders = yield* client.roles.list({ params: space })
        assert.deepStrictEqual(holders, [{ userId: asha.userId!, roles: ["owner"] }])

        const form = Schema.decodeUnknownSync(EntryForm)({
          _tag: "spend",
          date: "2026-11-02",
          payee: "Hill Stay",
          memo: "Rooms",
          source: "manual",
          sourceRef: null,
          amount: 4_500_000,
          category: "Accommodation",
          subcategory: null,
          paidBy: { _tag: "Fronted", member: { id: asha.id, handle: asha.handle } },
        })
        const entry = yield* client.entries.record({ params, headers: {}, payload: { form } })
        assert.strictEqual(entry.seq, 1)
        const reversal = yield* client.entries.reverse({
          params: { ledgerId, entryId: entry.id },
          headers: {},
          payload: { reason: "Booked twice" },
        })
        assert.strictEqual(reversal.reversesId, entry.id)
        const after1 = yield* client.entries.list({ params, query: { afterSeq: entry.seq } })
        assert.deepStrictEqual(after1.map((e) => e.seq), [2])

        yield* client.ledgers.balances({ params })
        const insights = yield* client.ledgers.insights({ params })
        assert.strictEqual(insights.entries, 0)
        const { journal } = yield* client.ledgers.journal({ params })
        assert.include(journal, "Retreat 2026")
        yield* client.spaces.history({ params: space, query: { limit: 10 } })

        const invite = yield* client.invites.create({
          params: space,
          headers: {},
          payload: { kind: "member", memberId: ravi.id, email: null },
        })
        const claimed = yield* client.invites.claim({ headers: {}, payload: { token: invite.token } })
        assert.deepStrictEqual(claimed, { spaceId, memberId: ravi.id })
        yield* client.invites.revoke({ params: { spaceId, inviteId: invite.inviteId }, headers: {} })

        const names = (yield* fake.calls).slice(start).map((call) => call.name)
        assert.deepStrictEqual(names, [
          "space.create",
          "module.enable",
          "member.add",
          "member.update",
          "member.list",
          "role.grant",
          "role.revoke",
          "role.set",
          "role.list",
          "entry.record",
          "entry.reverse",
          "entry.list",
          "balances.get",
          "ledger.insights",
          "ledger.export",
          "command.history",
          "invite.create",
          "invite.claim",
          "invite.revoke",
        ])
        const inputs = (yield* fake.calls).slice(start).map((call) => call.input)
        assert.deepStrictEqual(inputs[0], { ...retreat })
        assert.deepStrictEqual(inputs[1], { spaceId, module: "accounting" })
        assert.deepStrictEqual(inputs[3], { spaceId, memberId: ravi.id, email: "ravi@example.com" })
        assert.deepStrictEqual(inputs[7], { spaceId, memberId: ravi.id, role: "admin" })
        assert.deepStrictEqual(inputs[10], { ledgerId, entryId: entry.id, reason: "Booked twice" })
        assert.deepStrictEqual(inputs[11], { ledgerId, afterSeq: 1 })
      }))
  })

  describe("space reads", () => {
    it.effect("list and get a person's spaces with their books, run no command, and refuse another's space", () =>
      Effect.gen(function* () {
        const fake = yield* FakeDispatcher
        const asha = yield* EdgeTest.client(yield* newUser)
        const kiran = yield* EdgeTest.client(yield* newUser)
        const created = yield* asha.spaces.create({ headers: {}, payload: { ...retreat, slug: Slug.make("reads-2026") } })
        const spaceId = created.space.id
        const start = (yield* fake.calls).length

        const listed = yield* asha.spaces.list()
        assert.deepStrictEqual(listed.map((view) => view.space.id), [spaceId])
        assert.strictEqual(listed[0]!.modules.accounting?.id, created.modules.accounting?.id)
        const one = yield* asha.spaces.get({ params: { spaceId } })
        assert.deepStrictEqual(one, listed[0])
        assert.deepStrictEqual(yield* kiran.spaces.list(), [])
        const refused = yield* Effect.flip(kiran.spaces.get({ params: { spaceId } }))
        assert.instanceOf(refused, Forbidden)
        // Reads, not commands: nothing reached dispatch.
        assert.strictEqual((yield* fake.calls).length, start)

        assert.strictEqual((yield* rawGet("/v1/spaces")).status, 401)
        assert.strictEqual((yield* rawGet(`/v1/spaces/not-a-uuid`, yield* newUser)).status, 422)
      }))
  })

  describe("OpenAPI (D19)", () => {
    // Every command has one route, shaped by resource: people under their
    // space, money under its ledger.
    const expected = [
      "get /v1/spaces",
      "get /v1/spaces/{spaceId}",
      "post /v1/spaces",
      "post /v1/spaces/{spaceId}/modules",
      "post /v1/spaces/{spaceId}/members",
      // D81: the email of a member who has not joined.
      "patch /v1/spaces/{spaceId}/members/{memberId}",
      "get /v1/spaces/{spaceId}/members",
      "post /v1/spaces/{spaceId}/roles",
      "delete /v1/spaces/{spaceId}/roles/{userId}/{role}",
      // D82: the People tab's roles.
      "get /v1/spaces/{spaceId}/roles",
      "put /v1/spaces/{spaceId}/members/{memberId}/role",
      "get /v1/spaces/{spaceId}/history",
      "post /v1/spaces/{spaceId}/invites",
      "post /v1/invites/claims",
      "delete /v1/spaces/{spaceId}/invites/{inviteId}",
      "post /v1/ledgers/{ledgerId}/entries",
      "post /v1/ledgers/{ledgerId}/entries/{entryId}/reversal",
      "get /v1/ledgers/{ledgerId}/entries",
      "get /v1/ledgers/{ledgerId}/balances",
      "get /v1/ledgers/{ledgerId}/insights",
      "get /v1/ledgers/{ledgerId}/journal",
      // AI import (D9).
      "post /v1/ledgers/{ledgerId}/imports",
      "get /v1/ledgers/{ledgerId}/imports",
      "get /v1/ledgers/{ledgerId}/drafts",
      "patch /v1/ledgers/{ledgerId}/drafts/{draftId}",
      "post /v1/ledgers/{ledgerId}/drafts/{draftId}/accept",
      "post /v1/ledgers/{ledgerId}/drafts/{draftId}/discard",
    ]

    it.effect("lists every route, its error statuses and the Bearer session", () =>
      Effect.gen(function* () {
        const response = yield* rawGet("/openapi.json")
        assert.strictEqual(response.status, 200)
        const document = (yield* response.json) as {
          readonly openapi: string
          readonly paths: Record<string, Record<string, { readonly responses: Record<string, unknown> }>>
          readonly components: { readonly securitySchemes: Record<string, unknown> }
        }
        assert.match(document.openapi, /^3\.1/)
        const operations = Object.entries(document.paths).flatMap(([path, methods]) =>
          Object.keys(methods).map((method) => `${method} ${path}`),
        )
        assert.sameMembers(operations, expected)
        // ledger.open runs only nested, so it has no route.
        assert.notInclude(operations, "post /v1/ledgers")
        for (const [path, methods] of Object.entries(document.paths)) {
          for (const operation of Object.values(methods)) {
            assert.includeMembers(Object.keys(operation.responses), ["401", "403", "404", "409", "410", "422"], path)
          }
        }
        assert.deepInclude(Object.values(document.components.securitySchemes), { type: "http", scheme: "Bearer" })
      }))
  })
})
