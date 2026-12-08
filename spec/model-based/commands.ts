// One model command for each catalog command (D64): an input generator, a
// precondition on the model state, and how its picks become a call. The
// model's transition for the call is in spec/model/model.ts.
import { EntrySeq } from "@egre/accounting"
import type { CommandName } from "@egre/api"
import { Email, EntryId, Handle, InviteId, ModuleId, Slug, UserActor } from "@egre/domain"
import fc from "fast-check"
import { type Call, emailOf } from "../model/model.ts"
import { type Invite, spaceOf, type State } from "../model/state.ts"
import {
  type ActorPick,
  type Existing,
  existing,
  formPick,
  handles,
  type LedgerPick,
  ledgerPick,
  people,
  resolveActor,
  resolveForm,
  resolveLedger,
  resolveMember,
  resolveSpace,
  type SpacePick,
  spacePick,
} from "./generators.ts"

export interface ModelCommand<N extends CommandName, A> {
  // How often the generator picks it, against the others.
  readonly weight: number
  readonly input: fc.Arbitrary<A>
  // Whether the command makes sense in this state. A command that fails its
  // precondition is skipped, not run.
  readonly ready: (s: State) => boolean
  readonly resolve: (s: State, input: A, actor: ActorPick) => Call<N>
}

const hasSpace = (s: State) => s.spaces.length > 0
const hasLedger = (s: State) => s.ledgers.length > 0
const noId = "00000000-0000-0000-0000-000000000000"

const pickKnown = <T>(list: ReadonlyArray<T>, pick: Existing): T | undefined =>
  pick._tag === "known" && list.length > 0 ? list[pick.n % list.length] : undefined

// A call in one space, with an actor chosen for that space.
const onSpace = <N extends CommandName>(
  name: N,
  s: State,
  pick: SpacePick,
  actor: ActorPick,
  rest: (spaceId: string) => object,
): Call<N> => {
  const spaceId = resolveSpace(s, pick)
  return { name, input: { spaceId, ...rest(spaceId) } as never, actor: resolveActor(s, actor, spaceId) }
}

// A call on one ledger, with an actor chosen for the ledger's space, where
// the roles are.
const onLedger = <N extends CommandName>(
  name: N,
  s: State,
  pick: LedgerPick,
  actor: ActorPick,
  rest: (ledgerId: string) => object,
): Call<N> => {
  const ledgerId = resolveLedger(s, pick)
  return {
    name,
    input: { ledgerId, ...rest(ledgerId) } as never,
    actor: resolveActor(s, actor, spaceOf(s, ledgerId) ?? null),
  }
}

// A value 1 time in 4, else null.
const sometimes = <A>(arbitrary: fc.Arbitrary<A>) =>
  fc.oneof({ weight: 3, arbitrary: fc.constant(null) }, { weight: 1, arbitrary })

// Any invite; one that can be used now; one that has been claimed, or
// revoked; or none.
type InvitePick = Existing | { readonly _tag: "usable" | "claimed" | "revoked" | "expired"; readonly n: number }
const inviteOrUsed: fc.Arbitrary<InvitePick> = fc.oneof(
  { weight: 3, arbitrary: existing(3) },
  ...(["usable", "claimed", "revoked", "expired"] as const).map((_tag, i) => ({
    weight: [3, 3, 1, 1][i]!,
    arbitrary: fc.nat(99).map((n): InvitePick => ({ _tag, n })),
  })),
)
const pickInvite = (s: State, pick: InvitePick) => {
  if (pick._tag === "known" || pick._tag === "unknown") return pickKnown(s.invites, pick)
  const matches = {
    usable: (i: Invite) => !i.revoked && i.claimedBy === null && i.expiresAt > s.now,
    claimed: (i: Invite) => i.claimedBy !== null,
    revoked: (i: Invite) => i.revoked,
    expired: (i: Invite) => i.expiresAt <= s.now,
  }[pick._tag]
  const known = { _tag: "known", n: pick.n } as const
  return pickKnown(s.invites.filter(matches), known) ?? pickKnown(s.invites, known)
}

const make = <N extends CommandName, A>(command: ModelCommand<N, A>) => command

export const modelCommands = {
  "space.create": make({
    weight: 3,
    input: fc.record({
      kind: fc.constantFrom("event" as const, "event" as const, "group" as const),
      slug: fc.constantFrom("coorg", "hampi"),
      name: fc.constantFrom("Coorg retreat", "Hampi trip"),
      handle: fc.constantFrom(...handles),
      // Mostly the app's default modules (D76); sometimes none, accounting
      // by name, or a module the app does not have.
      modules: fc.constantFrom<ReadonlyArray<string> | undefined>(
        undefined,
        undefined,
        undefined,
        [],
        ["accounting"],
        ["chores"],
      ),
    }),
    ready: (s) => s.spaces.length < 4,
    resolve: (s, input, actor) => ({
      name: "space.create",
      input: {
        kind: input.kind,
        slug: Slug.make(input.slug),
        name: input.name,
        handle: Handle.make(input.handle),
        displayName: input.handle,
        ...(input.modules === undefined ? {} : { modules: input.modules.map((m) => ModuleId.make(m)) }),
      },
      actor: resolveActor(s, actor, null),
    }),
  }),

  // Turns a module on later: mostly accounting, which a space may have on
  // already (Conflict), sometimes one the app does not have.
  "module.enable": make({
    weight: 2,
    input: fc.record({ space: spacePick, module: fc.constantFrom("accounting", "accounting", "accounting", "chores") }),
    ready: hasSpace,
    resolve: (s, input, actor) =>
      onSpace("module.enable", s, input.space, actor, () => ({ module: ModuleId.make(input.module) })),
  }),

  // Turned on through module.enable or space.create; run directly, it opens
  // nothing: Forbidden where accounting is off, Conflict where it is on.
  "ledger.open": make({
    weight: 2,
    input: fc.record({ space: spacePick }),
    ready: hasSpace,
    resolve: (s, input, actor) => onSpace("ledger.open", s, input.space, actor, () => ({})),
  }),

  "member.add": make({
    weight: 4,
    input: fc.record({ space: spacePick, handle: fc.constantFrom(...handles), email: fc.boolean() }),
    ready: hasSpace,
    resolve: (s, input, actor) =>
      onSpace("member.add", s, input.space, actor, () => ({
        handle: Handle.make(input.handle),
        displayName: input.handle,
        email: input.email ? Email.make(`${input.handle}@example.com`) : null,
      })),
  }),

  "member.list": make({
    weight: 2,
    input: fc.record({ space: spacePick }),
    ready: hasSpace,
    resolve: (s, input, actor) => onSpace("member.list", s, input.space, actor, () => ({})),
  }),

  "role.grant": make({
    weight: 3,
    input: fc.record({
      space: spacePick,
      user: fc.constantFrom(...people),
      role: fc.constantFrom("owner" as const, "admin" as const, "participant" as const),
    }),
    ready: hasSpace,
    resolve: (s, input, actor) =>
      onSpace("role.grant", s, input.space, actor, () => ({ userId: input.user, role: input.role })),
  }),

  "role.revoke": make({
    weight: 2,
    input: fc.record({
      space: spacePick,
      user: fc.constantFrom(...people),
      role: fc.constantFrom("owner" as const, "admin" as const, "participant" as const),
    }),
    ready: hasSpace,
    resolve: (s, input, actor) =>
      onSpace("role.revoke", s, input.space, actor, () => ({ userId: input.user, role: input.role })),
  }),

  "entry.record": make({
    weight: 6,
    input: fc.record({ ledger: ledgerPick, form: formPick }),
    ready: hasLedger,
    resolve: (s, input, actor) =>
      onLedger("entry.record", s, input.ledger, actor, (ledgerId) => ({
        form: resolveForm(s, spaceOf(s, ledgerId), input.form),
      })),
  }),

  "entry.reverse": make({
    weight: 5,
    input: fc.record({
      // Any entry; one that has been reversed already; or none.
      entry: fc.oneof(
        { weight: 5, arbitrary: existing(1) },
        { weight: 4, arbitrary: fc.nat(99).map((n) => ({ _tag: "reversed", n }) as const) },
      ),
      // Usually the entry's own ledger; sometimes another one.
      elsewhere: sometimes(ledgerPick),
      reason: fc.constantFrom("Typed the wrong amount", "Duplicate", "Wrong payer", "Paid twice", " "),
    }),
    ready: (s) => s.entries.length > 0,
    resolve: (s, input, actor) => {
      const reversed = s.entries.filter((e) => s.entries.some((r) => r.reversesId === e.id))
      const entry = input.entry._tag === "reversed"
        ? pickKnown(reversed, { _tag: "known", n: input.entry.n }) ?? pickKnown(s.entries, { _tag: "known", n: input.entry.n })
        : pickKnown(s.entries, input.entry)
      const ledgerId = input.elsewhere === null && entry !== undefined
        ? entry.ledgerId
        : resolveLedger(s, input.elsewhere ?? { _tag: "known", n: 0 })
      return {
        name: "entry.reverse",
        input: {
          ledgerId: ledgerId as never,
          entryId: entry?.id ?? EntryId.make(input.entry._tag === "unknown" ? input.entry.id : noId),
          reason: input.reason,
        },
        // The actor is chosen for the space of the entry's ledger, where the
        // permission is.
        actor: resolveActor(s, actor, spaceOf(s, entry?.ledgerId ?? ledgerId) ?? null),
      }
    },
  }),

  "entry.list": make({
    weight: 2,
    input: fc.record({
      ledger: ledgerPick,
      afterSeq: fc.option(fc.integer({ min: 1, max: 4 }), { nil: undefined }),
      limit: fc.option(fc.integer({ min: 1, max: 4 }), { nil: undefined }),
    }),
    ready: hasLedger,
    resolve: (s, input, actor) =>
      onLedger("entry.list", s, input.ledger, actor, () => ({
        ...(input.afterSeq === undefined ? {} : { afterSeq: EntrySeq.make(input.afterSeq) }),
        ...(input.limit === undefined ? {} : { limit: input.limit }),
      })),
  }),

  "balances.get": make({
    weight: 2,
    input: fc.record({ ledger: ledgerPick }),
    ready: hasLedger,
    resolve: (s, input, actor) => onLedger("balances.get", s, input.ledger, actor, () => ({})),
  }),

  "ledger.insights": make({
    weight: 2,
    input: fc.record({ ledger: ledgerPick }),
    ready: hasLedger,
    resolve: (s, input, actor) => onLedger("ledger.insights", s, input.ledger, actor, () => ({})),
  }),

  "ledger.export": make({
    weight: 2,
    input: fc.record({ ledger: ledgerPick }),
    ready: hasLedger,
    resolve: (s, input, actor) => onLedger("ledger.export", s, input.ledger, actor, () => ({})),
  }),

  "invite.create": make({
    weight: 5,
    input: fc.record({
      space: spacePick,
      // Open links are refused (D49); a few runs still ask for one.
      kind: fc.constantFrom("member" as const, "member" as const, "admin" as const, "admin" as const, "open" as const),
      // Mostly a member of this space, sometimes of another; null 1 time in 6.
      member: fc.option(
        fc.record({
          from: fc.constantFrom("here", "here", "here", "here", "elsewhere"),
          n: fc.nat(99),
          ghost: fc.uuid(),
        }),
        { freq: 6 },
      ),
      // Mostly one of the people's addresses, in any case of letters, so a
      // claim by them works and by anyone else is refused (D48).
      email: fc.option(
        fc.oneof(
          { weight: 4, arbitrary: fc.record({ who: fc.constantFrom(...people), upper: fc.boolean() }) },
          { weight: 1, arbitrary: fc.constant(null) },
        ).map((e) => {
          if (e === null) return "new@example.com"
          const address = emailOf(e.who)
          return e.upper ? address.toUpperCase() : address
        }),
        { freq: 6 },
      ),
    }),
    ready: hasSpace,
    resolve: (s, input, actor) =>
      onSpace("invite.create", s, input.space, actor, (spaceId) => ({
        kind: input.kind,
        // Only a member link names a member, unless the pick says otherwise.
        memberId: input.member === null || (input.kind !== "member" && input.member.from === "here")
          ? null
          : resolveMember(s, spaceId, input.member).id,
        email: input.email === null ? null : Email.make(input.email),
      })),
  }),

  "invite.claim": make({
    weight: 6,
    input: fc.record({ invite: inviteOrUsed }),
    ready: (s) => s.invites.length > 0,
    resolve: (s, input, actor) => {
      const invite = pickInvite(s, input.invite)
      // The "manager" pick is the person the invite is addressed to, if any.
      const addressee = people.find((u) => emailOf(u) === invite?.email?.toLowerCase())
      return {
        name: "invite.claim",
        input: { token: invite?.token ?? `no-such-token-${input.invite._tag}` },
        actor: actor.kind === "manager" && addressee !== undefined
          ? new UserActor({ userId: addressee })
          : resolveActor(s, actor, null),
      }
    },
  }),

  "invite.revoke": make({
    weight: 4,
    input: fc.record({ invite: inviteOrUsed, elsewhere: sometimes(spacePick) }),
    ready: (s) => s.invites.length > 0,
    resolve: (s, input, actor) => {
      const invite = pickInvite(s, input.invite)
      const spaceId = input.elsewhere === null && invite !== undefined
        ? invite.spaceId
        : resolveSpace(s, input.elsewhere ?? { _tag: "known", n: 0 })
      return {
        name: "invite.revoke",
        input: {
          spaceId: spaceId as never,
          inviteId: InviteId.make(invite?.id ?? (input.invite._tag === "unknown" ? input.invite.id : noId)),
        },
        actor: resolveActor(s, actor, spaceId),
      }
    },
  }),

  "command.history": make({
    weight: 2,
    input: fc.record({ space: spacePick, limit: fc.option(fc.integer({ min: 1, max: 5 }), { nil: undefined }) }),
    ready: hasSpace,
    resolve: (s, input, actor) =>
      onSpace("command.history", s, input.space, actor, () => (input.limit === undefined ? {} : { limit: input.limit })),
  }),
  // biome-ignore lint: each command has its own input type
} satisfies { readonly [N in CommandName]: ModelCommand<N, any> }

// Steps of the world that are not commands: time passes, and invites expire.
export const clockStep = {
  weight: 2,
  input: fc.constantFrom(8, 31),
  ready: (s: State) => s.invites.length > 0,
} as const
