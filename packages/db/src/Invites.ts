import {
  Conflict,
  type Email,
  InviteId,
  type InviteProblem,
  InviteUnusable,
  type LedgerId,
  type MemberId,
  NotFound,
  type UserId,
} from "@egre/domain"
import { Clock, Context, Duration, Effect, Layer, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { createHash, randomBytes } from "node:crypto"
import { Ids } from "./Ids.ts"
import { firstRow, isForeignKeyViolation, isUniqueViolation } from "./internal.ts"
import { Invite, type InviteKind } from "./schemas.ts"

// How long a link lives unless the caller says otherwise (D48).
export const inviteLifetime: Record<InviteKind, Duration.Duration> = {
  member: Duration.days(30),
  admin: Duration.days(7),
  open: Duration.days(30),
}

// A new token: 128 random bits, base64url. Shown once and never stored.
export const newInviteToken = (): string => randomBytes(16).toString("base64url")

// The SHA-256 of a token, which is all the database keeps (D48).
export const hashInviteToken = (token: string): Uint8Array => new Uint8Array(createHash("sha256").update(token).digest())

export interface NewInvite {
  readonly ledgerId: LedgerId
  readonly kind: InviteKind
  // Required for a member link: the member it claims.
  readonly memberId?: MemberId | null
  // Required for an admin invite: the address it is bound to.
  readonly email?: Email | null
  readonly lifetime?: Duration.Input
}

export interface ClaimOptions {
  // For an admin invite: the member the new admin gets, if the command made one.
  readonly memberId?: MemberId
}

export class Invites extends Context.Service<Invites, {
  // Returns the invite and its token. The token is not stored and cannot be
  // shown again. NotFound: no such ledger or member.
  readonly create: (input: NewInvite) => Effect.Effect<{ readonly invite: Invite; readonly token: string }, NotFound>
  readonly get: (id: InviteId) => Effect.Effect<Invite, NotFound>
  readonly list: (ledgerId: LedgerId) => Effect.Effect<ReadonlyArray<Invite>>
  // The invite with this token hash, if it can be used now.
  readonly findByTokenHash: (tokenHash: Uint8Array) => Effect.Effect<Invite, InviteUnusable>
  // Claims the invite for a user, once (D48). A member link also links its
  // member to the user. An open link is checked and returned, but never
  // marked claimed, because many people use it. Two concurrent claims: one
  // wins, the other gets InviteUnusable "claimed".
  // Conflict: the member belongs to another user, or the user already has a
  // member in the ledger.
  readonly claim: (
    tokenHash: Uint8Array,
    userId: UserId,
    options?: ClaimOptions,
  ) => Effect.Effect<Invite, InviteUnusable | Conflict>
  // Revoking twice is the same as once. Conflict: the invite has been claimed.
  readonly revoke: (id: InviteId) => Effect.Effect<Invite, NotFound | Conflict>
}>()("egre/db/Invites") {
  static readonly layer = Layer.effect(
    Invites,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const ids = yield* Ids

      const columns = sql.literal(
        "id, ledger_id, kind, member_id, email, token_hash, expires_at, revoked_at, claimed_at, claimed_by, claimed_member_id",
      )
      const decodeAll = Schema.decodeUnknownEffect(Schema.Array(Invite))
      const notFound = (id: string) => new NotFound({ resource: "invite", id })
      const unusable = (reason: InviteProblem) => new InviteUnusable({ reason })
      const now = Effect.map(Clock.currentTimeMillis, (ms) => new Date(ms))

      // Why an invite cannot be used, or undefined if it can.
      const problem = (invite: Invite, at: Date): InviteProblem | undefined =>
        invite.revokedAt !== null
          ? "revoked"
          : invite.claimedAt !== null
            ? "claimed"
            : invite.expiresAt.getTime() <= at.getTime()
              ? "expired"
              : undefined

      const create = Effect.fn("Invites.create")(function* (input: NewInvite) {
        const id = InviteId.make(yield* ids.next)
        const token = newInviteToken()
        const at = yield* now
        const lifetime = input.lifetime === undefined ? inviteLifetime[input.kind] : Duration.fromInputUnsafe(input.lifetime)
        const rows = yield* sql`
          INSERT INTO invites ${
            sql.insert({
              id,
              ledgerId: input.ledgerId,
              kind: input.kind,
              memberId: input.memberId ?? null,
              email: input.email ?? null,
              tokenHash: hashInviteToken(token),
              expiresAt: new Date(at.getTime() + Duration.toMillis(lifetime)),
            })
          }
          RETURNING ${columns}`.pipe(
          Effect.catchIf(isForeignKeyViolation("invites_member_fk"), () =>
            Effect.fail(notFound(input.memberId ?? "")),
          ),
          Effect.catchIf(isForeignKeyViolation("invites_ledger_id_fkey"), () =>
            Effect.fail(new NotFound({ resource: "ledger", id: input.ledgerId })),
          ),
          Effect.catchTag("SqlError", Effect.die),
        )
        const invite = yield* firstRow(Invite, rows, () => notFound(id))
        return { invite, token }
      })

      const get = Effect.fn("Invites.get")(function* (id: InviteId) {
        const rows = yield* Effect.orDie(sql`SELECT ${columns} FROM invites WHERE id = ${id}`)
        return yield* firstRow(Invite, rows, () => notFound(id))
      })

      const list = Effect.fn("Invites.list")(function* (ledgerId: LedgerId) {
        const rows = yield* sql`SELECT ${columns} FROM invites WHERE ledger_id = ${ledgerId} ORDER BY created_at, id`
        return yield* decodeAll(rows)
      }, Effect.orDie)

      const byHash = (tokenHash: Uint8Array) =>
        Effect.orDie(sql`SELECT ${columns} FROM invites WHERE token_hash = ${tokenHash}`).pipe(
          Effect.flatMap((rows) => firstRow(Invite, rows, () => unusable("unknown"))),
        )

      const findByTokenHash = Effect.fn("Invites.findByTokenHash")(function* (tokenHash: Uint8Array) {
        const invite = yield* byHash(tokenHash)
        const reason = problem(invite, yield* now)
        if (reason !== undefined) return yield* unusable(reason)
        return invite
      })

      const claim = Effect.fn("Invites.claim")(function* (
        tokenHash: Uint8Array,
        userId: UserId,
        options?: ClaimOptions,
      ) {
        const at = yield* now
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            // The WHERE clause is the claim rule. Under concurrency the second
            // UPDATE waits for the first, re-checks the row, and matches nothing.
            const rows = yield* Effect.orDie(sql`
              UPDATE invites SET claimed_at = ${at}, claimed_by = ${userId},
                claimed_member_id = coalesce(${options?.memberId ?? null}::uuid, member_id)
              WHERE token_hash = ${tokenHash} AND kind <> 'open'
                AND revoked_at IS NULL AND claimed_at IS NULL AND expires_at > ${at}
              RETURNING ${columns}`)
            if (rows.length === 0) {
              const invite = yield* byHash(tokenHash)
              const reason = problem(invite, at)
              if (reason !== undefined) return yield* unusable(reason)
              // Only an open link reaches here.
              return invite
            }
            const invite = yield* firstRow(Invite, rows, () => unusable("unknown"))
            if (invite.kind === "member" && invite.memberId !== null) {
              const linked = yield* sql`
                UPDATE members SET user_id = ${userId}
                WHERE id = ${invite.memberId} AND (user_id IS NULL OR user_id = ${userId})
                RETURNING id`.pipe(
                Effect.catchIf(isUniqueViolation("members_user_unique"), () =>
                  Effect.fail(new Conflict({ message: "The user already has a member in this ledger" })),
                ),
                Effect.catchTag("SqlError", Effect.die),
              )
              if (linked.length === 0) {
                return yield* new Conflict({ message: "The member belongs to another user" })
              }
            }
            return invite
          }),
        ).pipe(Effect.catchTag("SqlError", Effect.die))
      })

      const revoke = Effect.fn("Invites.revoke")(function* (id: InviteId) {
        const at = yield* now
        const rows = yield* Effect.orDie(sql`
          UPDATE invites SET revoked_at = ${at}
          WHERE id = ${id} AND revoked_at IS NULL AND claimed_at IS NULL
          RETURNING ${columns}`)
        if (rows.length > 0) return yield* firstRow(Invite, rows, () => notFound(id))
        const invite = yield* get(id)
        if (invite.claimedAt !== null) return yield* new Conflict({ message: "The invite has been claimed" })
        return invite
      })

      return Invites.of({ create, get, list, findByTokenHash, claim, revoke })
    }),
  )
}
