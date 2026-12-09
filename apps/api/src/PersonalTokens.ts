// Personal tokens (D52, D79): a person makes one in the app for an agent,
// which sends it as `Authorization: Bearer egre_...` to MCP and acts for
// that person (AgentActor, D38). The token is shown once. Only its SHA-256
// hash is stored, and revoking it adds a row; nothing is updated or deleted.
import { AgentActor, Ids, NotFound, Unauthenticated, UserId, Uuid } from "@egre/domain"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { createHash, randomBytes } from "node:crypto"

// Every token starts with this, so a leaked one is easy to recognize.
export const tokenPrefix = "egre_"

export const PersonalTokenId = Uuid.pipe(Schema.brand("PersonalTokenId"))
export type PersonalTokenId = typeof PersonalTokenId.Type

export const TokenName = Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(100))

// A token as its owner sees it in a list: never the token itself.
export class PersonalToken extends Schema.Class<PersonalToken>("PersonalToken")({
  id: PersonalTokenId,
  name: Schema.String,
  createdAt: Schema.Date,
}) {}

// 256 random bits, base64url, after the prefix.
const newToken = (): string => `${tokenPrefix}${randomBytes(32).toString("base64url")}`

// The SHA-256 of a token, which is all the database keeps.
export const hashToken = (token: string): Uint8Array => new Uint8Array(createHash("sha256").update(token).digest())

const decodeTokens = Schema.decodeUnknownEffect(Schema.Array(PersonalToken))
const decodeOwners = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ id: PersonalTokenId, userId: UserId })),
)

export class PersonalTokens extends Context.Service<PersonalTokens, {
  // Makes a token. The returned text is the only copy.
  readonly create: (
    userId: UserId,
    name: string,
  ) => Effect.Effect<{ readonly token: string; readonly record: PersonalToken }>
  // The user's tokens that are not revoked, oldest first.
  readonly list: (userId: UserId) => Effect.Effect<ReadonlyArray<PersonalToken>>
  // Revoking twice is the same as once. NotFound: no such token of this user.
  readonly revoke: (userId: UserId, id: PersonalTokenId) => Effect.Effect<void, NotFound>
  // The agent of a token that exists and is not revoked.
  readonly agentOf: (token: string) => Effect.Effect<AgentActor, Unauthenticated>
}>()("egre/api/PersonalTokens") {
  static readonly layer = Layer.effect(
    PersonalTokens,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const ids = yield* Ids

      const create = Effect.fn("PersonalTokens.create")(function* (userId: UserId, name: string) {
        const id = yield* ids.next
        const token = newToken()
        const rows = yield* sql`
          INSERT INTO personal_tokens ${sql.insert({ id, userId, name, tokenHash: hashToken(token) })}
          RETURNING id, name, created_at`
        const [record] = yield* decodeTokens(rows)
        if (record === undefined) return yield* Effect.die(new Error("the token just inserted is missing"))
        return { token, record }
      }, Effect.orDie)

      const list = Effect.fn("PersonalTokens.list")(function* (userId: UserId) {
        const rows = yield* sql`
          SELECT t.id, t.name, t.created_at FROM personal_tokens t
          WHERE t.user_id = ${userId}
            AND NOT EXISTS (SELECT 1 FROM personal_token_revocations r WHERE r.token_id = t.id)
          ORDER BY t.created_at, t.id`
        return yield* decodeTokens(rows)
      }, Effect.orDie)

      const revoke = Effect.fn("PersonalTokens.revoke")(function* (userId: UserId, id: PersonalTokenId) {
        const owned = yield* sql`SELECT id FROM personal_tokens WHERE id = ${id} AND user_id = ${userId}`.pipe(
          Effect.orDie,
        )
        if (owned.length === 0) return yield* new NotFound({ resource: "token", id })
        yield* sql`INSERT INTO personal_token_revocations ${sql.insert({ tokenId: id })} ON CONFLICT DO NOTHING`.pipe(
          Effect.orDie,
        )
      })

      const agentOf = Effect.fn("PersonalTokens.agentOf")(function* (token: string) {
        if (!token.startsWith(tokenPrefix)) return yield* new Unauthenticated()
        const rows = yield* sql`
          SELECT t.id, t.user_id FROM personal_tokens t
          WHERE t.token_hash = ${hashToken(token)}
            AND NOT EXISTS (SELECT 1 FROM personal_token_revocations r WHERE r.token_id = t.id)`.pipe(
          Effect.flatMap(decodeOwners),
          Effect.orDie,
        )
        const owner = Option.fromUndefinedOr(rows[0])
        if (Option.isNone(owner)) return yield* new Unauthenticated()
        return new AgentActor({ agentId: owner.value.id, onBehalfOf: owner.value.userId })
      })

      return PersonalTokens.of({ create, list, revoke, agentOf })
    }),
  )
}
