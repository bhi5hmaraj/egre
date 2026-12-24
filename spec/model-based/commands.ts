// One model command for each catalog command (D64): an input generator, a
// precondition on the model state, and how its picks become a call. The
// model's transition for the call is in spec/model/model.ts.
import { EntrySeq, ImportContent } from "@egre/accounting"
import type { CommandName } from "@egre/api"
import { Email, EntryId, Handle, InviteId, ModuleId, Slug, UserActor, UserId } from "@egre/domain"
import fc from "fast-check"
import { type Call, emailOf, userWithEmail } from "../model/model.ts"
import { type Draft, type Invite, membersIn, spaceOf, type State } from "../model/state.ts"
import {
  type ActorPick,
  type Existing,
  existing,
  formPick,
  handles,
  type LedgerPick,
  ledgerPick,
  type MemberPick,
  memberPick,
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

// A member's email (D81): none; an address someone signed in with
// (<handle>@example.com, in any case); or one no one signed in with
// (@example.org). The local part is a handle, not always the member's own,
// so two members of a space sometimes share an address (Conflict).
const emailPick: fc.Arbitrary<Email | null> = fc.oneof(
  { weight: 2, arbitrary: fc.constant(null) },
  {
    weight: 3,
    arbitrary: fc.record({
      who: fc.constantFrom(...handles),
      domain: fc.constantFrom("example.com", "example.com", "example.org"),
      upper: fc.boolean(),
    }).map(({ who, domain, upper }) => Email.make(upper ? `${who}@${domain}`.toUpperCase() : `${who}@${domain}`)),
  },
)

// ---------------------------------------------------------------------------
// AI import (D9, D39, D80)

// A few small files, so that some uploads repeat a file (Conflict): PDFs,
// and a CSV statement (D80).
const base64 = (text: string) => ImportContent.make(Buffer.from(text, "latin1").toString("base64"))
const files = [
  ...[0, 1, 2, 3].map((n) => ({ extension: "pdf", content: base64(`%PDF-1.4\n% egre model file ${n}\n%%EOF\n`) })),
  { extension: "csv", content: base64("Date,Narration,Withdrawal\n2026-01-10,RASOI RESTAURANT,2400.00\n") },
]

const hasImport = (s: State) => s.imports.length > 0
const hasDraft = (s: State) => s.drafts.length > 0

// Any import; a pending one; or none.
type ImportPick = Existing | { readonly _tag: "pending"; readonly n: number }
const importPick: fc.Arbitrary<ImportPick> = fc.oneof(
  { weight: 2, arbitrary: existing(4) },
  { weight: 4, arbitrary: fc.nat(99).map((n): ImportPick => ({ _tag: "pending", n })) },
)
const pickImport = (s: State, pick: ImportPick) =>
  pick._tag === "pending"
    ? pickKnown(s.imports.filter((i) => i.status === "pending"), { _tag: "known", n: pick.n }) ??
      pickKnown(s.imports, { _tag: "known", n: pick.n })
    : pickKnown(s.imports, pick)

// Any draft; a pending one; or none.
type DraftPick = Existing | { readonly _tag: "pending"; readonly n: number }
const draftPick: fc.Arbitrary<DraftPick> = fc.oneof(
  { weight: 3, arbitrary: existing(4) },
  { weight: 5, arbitrary: fc.nat(99).map((n): DraftPick => ({ _tag: "pending", n })) },
)
const pickDraft = (s: State, pick: DraftPick): Draft | undefined =>
  pick._tag === "pending"
    ? pickKnown(s.drafts.filter((d) => d.status === "pending"), { _tag: "known", n: pick.n }) ??
      pickKnown(s.drafts, { _tag: "known", n: pick.n })
    : pickKnown(s.drafts, pick)

// A row as an extractor might read it. Counterparties sometimes name a
// member, so payers are suggested.
const rowPick = fc.record({
  date: fc.constantFrom("2026-01-10", "2026-01-11"),
  description: fc.constantFrom("Dinner at Rasoi", "Homestay advance", "UPI transfer", "  Bus tickets "),
  amount: fc.integer({ min: 1, max: 500_000 }),
  direction: fc.constantFrom("in" as const, "out" as const),
  counterparty: fc.constantFrom("Swiggy", "UPI/ravi/1234", "Meera", "asha", " ", "Neha Kumar"),
  category: fc.constantFrom("Food", "Accommodation", "Travel", "Other"),
  confidence: fc.constantFrom(0.2, 0.55, 0.9, 1),
})

// A draft's call: the draft's own ledger, sometimes another; the actor is
// chosen in the space where the permission is.
const onDraft = <N extends "draft.accept" | "draft.discard">(
  name: N,
  s: State,
  input: { readonly draft: DraftPick; readonly elsewhere: LedgerPick | null },
  actor: ActorPick,
): Call<N> => {
  const draft = pickDraft(s, input.draft)
  const ledgerId = input.elsewhere === null && draft !== undefined
    ? draft.ledgerId
    : resolveLedger(s, input.elsewhere ?? { _tag: "known", n: 0 })
  return {
    name,
    input: {
      ledgerId,
      draftId: draft?.id ?? (input.draft._tag === "unknown" ? input.draft.id : noId),
    } as never,
    actor: resolveActor(s, actor, spaceOf(s, ledgerId) ?? null),
  }
}

// A member of the draft's space, or no one.
const fieldMember = (s: State, spaceId: string | undefined, pick: MemberPick | null) =>
  pick === null ? null : resolveMember(s, spaceId, pick).id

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
    input: fc.record({
      space: spacePick,
      handle: fc.constantFrom(...handles),
      email: emailPick,
      // Sometimes the email of someone in the space already: such a member
      // stays waiting, and member.link then meets a Conflict (D81).
      insider: fc.option(fc.nat(99), { freq: 4 }),
    }),
    ready: hasSpace,
    resolve: (s, input, actor) =>
      onSpace("member.add", s, input.space, actor, (spaceId) => {
        const inside = membersIn(s, spaceId).filter((m) => m.userId !== null)
        const insider = input.insider === null ? undefined : inside[input.insider % Math.max(inside.length, 1)]
        return {
          handle: Handle.make(input.handle),
          displayName: input.handle,
          email: insider?.userId == null ? input.email : Email.make(emailOf(insider.userId)),
        }
      }),
  }),

  "member.update": make({
    weight: 3,
    input: fc.record({ space: spacePick, member: memberPick, email: emailPick }),
    ready: hasSpace,
    resolve: (s, input, actor) =>
      onSpace("member.update", s, input.space, actor, (spaceId) => ({
        memberId: resolveMember(s, spaceId, input.member).id,
        email: input.email,
      })),
  }),

  // Run for a person at sign-in, never by an agent or a job (D81).
  "member.link": make({
    weight: 3,
    input: fc.record({ space: spacePick, member: memberPick, waiting: fc.option(fc.nat(99), { freq: 2 }) }),
    ready: hasSpace,
    resolve: (s, input, actor) => {
      // Half the time, a member with an email who has not joined: the ones
      // a sign-in would link, or whose person is in the space already.
      const waiting = s.members.filter((m) => m.email !== null && m.userId === null)
      // On even picks, prefer those whose person is in the space already
      // through another member: the Conflict case, rare by chance alone.
      const blocked = waiting.filter((m) => {
        const person = userWithEmail(m.email!)
        return person !== null && membersIn(s, m.spaceId).some((other) => other.userId === person)
      })
      const pool = input.waiting !== null && input.waiting % 2 === 0 && blocked.length > 0 ? blocked : waiting
      const chosen = input.waiting === null ? undefined : pickKnown(pool, { _tag: "known", n: input.waiting })
      const spaceId = chosen?.spaceId ?? resolveSpace(s, input.space)
      const memberId = chosen?.id ?? resolveMember(s, spaceId, input.member).id
      // The "manager" pick is the person who signed in with the member's
      // email, if anyone did.
      const email = s.members.find((m) => m.id === memberId)?.email
      const owner = email === null || email === undefined ? null : userWithEmail(email)
      return {
        name: "member.link",
        input: { spaceId, memberId } as never,
        actor: actor.kind === "manager" && owner !== null
          ? new UserActor({ userId: UserId.make(owner) })
          : resolveActor(s, actor, spaceId),
      }
    },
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

  // D82. The member is often the actor's own, so a sole owner steps down
  // (Conflict), and often one who has not joined (Conflict for owner or
  // admin).
  "role.set": make({
    weight: 4,
    input: fc.record({
      space: spacePick,
      member: fc.oneof(
        { weight: 4, arbitrary: memberPick },
        { weight: 2, arbitrary: fc.constant("self" as const) },
        { weight: 2, arbitrary: fc.nat(99).map((n) => ({ waiting: n })) },
      ),
      role: fc.constantFrom("owner" as const, "admin" as const, "participant" as const),
    }),
    ready: hasSpace,
    resolve: (s, input, actor) => {
      const spaceId = resolveSpace(s, input.space)
      const who = resolveActor(s, actor, spaceId)
      const user = who._tag === "user" ? who.userId : who._tag === "agent" ? who.onBehalfOf : null
      const here = membersIn(s, spaceId)
      const pick = input.member
      // The actor's own member, or one who has not joined; else the first
      // member here.
      const special = pick === "self"
        ? here.find((m) => m.userId === user)
        : "waiting" in pick
        ? pickKnown(here.filter((m) => m.userId === null), { _tag: "known", n: pick.waiting })
        : undefined
      const memberId = special?.id ??
        resolveMember(s, spaceId, pick !== "self" && "from" in pick ? pick : { from: "here", n: 0, ghost: noId }).id
      return { name: "role.set", input: { spaceId, memberId, role: input.role } as never, actor: who }
    },
  }),

  "role.list": make({
    weight: 2,
    input: fc.record({ space: spacePick }),
    ready: hasSpace,
    resolve: (s, input, actor) => onSpace("role.list", s, input.space, actor, () => ({})),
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

  "import.create": make({
    weight: 5,
    input: fc.record({
      ledger: ledgerPick,
      file: fc.nat(files.length - 1),
      // % is the file's extension.
      filename: fc.constantFrom("statement.%", " receipt.% "),
    }),
    ready: hasLedger,
    resolve: (s, input, actor) =>
      onLedger("import.create", s, input.ledger, actor, () => ({
        filename: input.filename.replace("%", files[input.file]!.extension),
        contentType: files[input.file]!.extension === "pdf" ? "application/pdf" : "text/csv",
        content: files[input.file]!.content,
      })),
  }),

  "import.list": make({
    weight: 1,
    input: fc.record({ ledger: ledgerPick }),
    ready: hasLedger,
    resolve: (s, input, actor) => onLedger("import.list", s, input.ledger, actor, () => ({})),
  }),

  // As the extractor runs it: the rows it read, or why it failed.
  // Weighted up, with rows most times: drafts come two steps after a
  // ledger, and the draft commands need them.
  "import.finish": make({
    weight: 7,
    input: fc.record({
      import: importPick,
      elsewhere: sometimes(ledgerPick),
      outcome: fc.oneof(
        { weight: 1, arbitrary: fc.constant({ _tag: "Failed" as const, error: "The file could not be read" }) },
        {
          weight: 4,
          arbitrary: fc.record({
            _tag: fc.constant("Extracted" as const),
            rows: fc.oneof(
              { weight: 1, arbitrary: fc.constant([]) },
              { weight: 5, arbitrary: fc.array(rowPick, { minLength: 1, maxLength: 3 }) },
            ),
            dropped: fc.nat(2),
          }),
        },
      ),
    }),
    ready: hasImport,
    resolve: (s, input, actor) => {
      const found = pickImport(s, input.import)
      const ledgerId = input.elsewhere === null && found !== undefined
        ? found.ledgerId
        : resolveLedger(s, input.elsewhere ?? { _tag: "known", n: 0 })
      return {
        name: "import.finish",
        input: {
          ledgerId: ledgerId as never,
          importId: (found?.id ?? (input.import._tag === "unknown" ? input.import.id : noId)) as never,
          outcome: input.outcome as never,
        },
        actor: resolveActor(s, actor, spaceOf(s, ledgerId) ?? null),
      }
    },
  }),

  "draft.list": make({
    weight: 1,
    input: fc.record({ ledger: ledgerPick, import: sometimes(importPick) }),
    ready: hasLedger,
    resolve: (s, input, actor) => {
      const found = input.import === null ? undefined : pickImport(s, input.import)
      return onLedger("draft.list", s, input.ledger, actor, () => (found === undefined ? {} : { importId: found.id }))
    },
  }),

  "draft.edit": make({
    weight: 8,
    input: fc.record({
      draft: draftPick,
      elsewhere: sometimes(ledgerPick),
      // The version the draft is at, but 1 time in 6 one it is not at.
      staleOften: fc.nat(5),
      row: rowPick,
      payer: fc.option(memberPick, { freq: 4 }),
      among: fc.array(memberPick, { maxLength: 3 }),
      receivedBy: fc.option(memberPick, { freq: 4 }),
    }),
    ready: hasDraft,
    resolve: (s, input, actor) => {
      const draft = pickDraft(s, input.draft)
      const ledgerId = input.elsewhere === null && draft !== undefined
        ? draft.ledgerId
        : resolveLedger(s, input.elsewhere ?? { _tag: "known", n: 0 })
      const spaceId = spaceOf(s, ledgerId)
      return {
        name: "draft.edit",
        input: {
          ledgerId: ledgerId as never,
          draftId: (draft?.id ?? (input.draft._tag === "unknown" ? input.draft.id : noId)) as never,
          version: (draft?.version ?? 1) + (input.staleOften === 0 ? 1 : 0),
          fields: {
            date: input.row.date,
            description: input.row.description.trim(),
            amount: input.row.amount,
            direction: input.row.direction,
            category: input.row.category,
            payer: fieldMember(s, spaceId, input.payer),
            among: input.among.map((m) => fieldMember(s, spaceId, m)!),
            receivedBy: fieldMember(s, spaceId, input.receivedBy),
          } as never,
        },
        actor: resolveActor(s, actor, spaceId ?? null),
      }
    },
  }),

  "draft.accept": make({
    weight: 8,
    input: fc.record({ draft: draftPick, elsewhere: sometimes(ledgerPick) }),
    ready: hasDraft,
    resolve: (s, input, actor) => onDraft("draft.accept", s, input, actor),
  }),

  "draft.discard": make({
    weight: 6,
    input: fc.record({ draft: draftPick, elsewhere: sometimes(ledgerPick) }),
    ready: hasDraft,
    resolve: (s, input, actor) => onDraft("draft.discard", s, input, actor),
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
