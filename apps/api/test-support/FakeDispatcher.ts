// A Dispatcher for edge tests, until the real one exists (D70). It keeps
// the promises of the contract that the edge relies on:
//  - its catalog has every catalog command, with a doc, the catalog's
//    effects and schemas, and a body that returns a valid success;
//  - `dispatch` decodes raw input (InvalidInput) and finds the command
//    (NotFound);
//  - an agent may not run post or admin commands (Forbidden, D39);
//  - bodies see the actor through CurrentCommand.
// It also records every call and can be told to fail the next one, so tests
// can check what reached dispatch and how each failure maps to a status.
// It is a SpaceReader too, over the same state: a person's spaces are the
// ones where a member is linked to them, with no roles, and any other space
// is Forbidden. The space reads run no command, so they are not calls.
//
// The state is in memory: spaces, their ledgers, members, entries and invite
// tokens, enough for a client to create an event with its books, add
// members and record entries. Like the app, it turns accounting on in a new
// space unless the caller names other modules.
import {
  type AnyCommand,
  CurrentCommand,
  type DispatchOptions,
  Dispatcher,
  defineCommand,
  signedIn,
  SpaceReader,
} from "@egre/commands"
import {
  type Actor,
  CommandId,
  Forbidden,
  InvalidInput,
  InviteUnusable,
  NotFound,
  Unauthenticated,
} from "@egre/domain"
import { Context, Effect, Layer, Schema } from "effect"
import { Catalog, type CommandName } from "../src/catalog.ts"

type Input<N extends CommandName> = (typeof Catalog)[N]["input"]["Type"]
type Success<N extends CommandName> = (typeof Catalog)[N]["success"]["Type"]

export interface DispatchCall {
  readonly name: string
  readonly input: unknown
  readonly actor: Actor
  readonly options: DispatchOptions | undefined
}

export class FakeDispatcher extends Context.Service<FakeDispatcher, {
  // Every call that reached run or dispatch, oldest first.
  readonly calls: Effect.Effect<ReadonlyArray<DispatchCall>>
  // The next call fails with this error, whatever the command.
  readonly failNext: (error: unknown) => Effect.Effect<void>
}>()("egre/api/test-support/FakeDispatcher") {
  // The fake as both the Dispatcher and its control. Each build has its own
  // state.
  static readonly layer: Layer.Layer<Dispatcher | FakeDispatcher | SpaceReader> = Layer.effectContext(
    Effect.sync(() => {
      const fake = makeFake()
      return Context.make(Dispatcher, fake.dispatcher).pipe(
        Context.add(FakeDispatcher, fake.control),
        Context.add(SpaceReader, fake.reader),
      )
    }),
  )
}

// The doc each fake command carries. The real docs come with the real
// commands; MCP tool descriptions come from whichever Dispatcher runs.
export const fakeDocs: Record<CommandName, string> = {
  "space.create": "Create an event or a group. You become its owner and a member. Its books open too.",
  "module.enable": "Turn a module on in an event or a group.",
  "ledger.open": "Open the books of an event or a group.",
  "member.add": "Add a person to an event before they have an account.",
  "member.update": "Set or clear the email of a member who has not joined.",
  "member.link": "Link the signed-in person to a member with their verified email.",
  "member.list": "List the members of an event.",
  "role.grant": "Give a signed-up user a role in an event.",
  "role.revoke": "Take a role in an event away from a user.",
  "role.set": "Make a member who has joined an owner, an admin or only a participant.",
  "role.list": "List who holds a role of their own in an event.",
  "entry.record": "Record money from a form.",
  "entry.reverse": "Reverse an entry, with a reason.",
  "entry.list": "List a ledger's entries, oldest first.",
  "balances.get": "Get the balances of accounts and members, and the settlements that clear them.",
  "ledger.insights": "The numbers behind an event's charts: money in, spending, what is left and each member's position.",
  "ledger.export": "Export the whole ledger as a Ledger journal.",
  "invite.create": "Create an invite link. The token is shown once.",
  "invite.claim": "Claim an invite with its token.",
  "invite.revoke": "Revoke an invite link.",
  "command.history": "The audit trail of an event: who did what.",
  "import.create": "Upload a PDF or a spreadsheet to read into draft entries.",
  "import.list": "List a ledger's uploaded files, newest first.",
  "import.finish": "Finish an import with the rows read from it.",
  "draft.list": "List a ledger's draft entries.",
  "draft.edit": "Change the fields of a draft entry.",
  "draft.accept": "Accept a draft entry. It is recorded.",
  "draft.discard": "Discard a draft entry.",
}

const uuid = (n: number) => `00000000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`

const makeFake = () => {
  let counter = 0
  const nextId = () => uuid(++counter)
  const calls: Array<DispatchCall> = []
  let pending: { readonly error: unknown } | undefined

  interface SpaceState {
    readonly space: Success<"space.create">["space"]
    readonly members: Array<Success<"member.add">>
    // Owner or admin, by user: role.set's, and the creator's owner.
    readonly roles: Map<string, "owner" | "admin">
  }
  interface LedgerState {
    readonly ledger: Success<"ledger.open">
    readonly space: SpaceState
    readonly entries: Array<Success<"entry.record">>
  }
  const spaces = new Map<string, SpaceState>()
  const ledgers = new Map<string, LedgerState>()
  const invites = new Map<string, { readonly spaceId: string; readonly memberId: string | null }>()

  const decode = <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S, value: unknown) =>
    Schema.decodeUnknownSync(schema)(value) as S["Type"]

  const spaceOf = (spaceId: string) =>
    Effect.suspend(() => {
      const state = spaces.get(spaceId)
      return state === undefined ? Effect.fail(new NotFound({ resource: "space", id: spaceId })) : Effect.succeed(state)
    })

  const ledgerOf = (ledgerId: string) =>
    Effect.suspend(() => {
      const state = ledgers.get(ledgerId)
      return state === undefined ? Effect.fail(new NotFound({ resource: "ledger", id: ledgerId })) : Effect.succeed(state)
    })

  // Turns accounting on: opens the space's books, and returns the ledger as
  // the core returns a module's result, encoded.
  const openBooks = (space: SpaceState) => {
    const ledger = decode(Catalog["ledger.open"].success, {
      id: nextId(),
      spaceId: space.space.id,
      currency: "INR",
      status: "open",
    })
    ledgers.set(ledger.id, { ledger, space, entries: [] })
    return Schema.encodeSync(Catalog["ledger.open"].success)(ledger)
  }

  // What turning these modules on returns, by module id. Only accounting is
  // known.
  const turnOn = (space: SpaceState, names: ReadonlyArray<string>) =>
    Effect.suspend(() => {
      const unknown = names.find((name) => name !== "accounting")
      if (unknown !== undefined) return Effect.fail(new InvalidInput({ message: `There is no module "${unknown}"` }))
      return Effect.succeed(Object.fromEntries(names.map((name) => [name, openBooks(space)] as const)))
    })

  const userIdOf = (actor: Actor) =>
    actor._tag === "user" ? actor.userId : actor._tag === "agent" ? actor.onBehalfOf : null

  const fake = <N extends CommandName, E>(
    name: N,
    run: (input: Input<N>) => Effect.Effect<Success<N>, E, CurrentCommand>,
  ): AnyCommand =>
    defineCommand({
      name,
      doc: fakeDocs[name],
      effects: Catalog[name].effects,
      input: Catalog[name].input as Schema.Codec<Input<N>, unknown>,
      success: Catalog[name].success as Schema.Codec<Success<N>, unknown>,
      errors: [],
      scopeOf: () => Effect.succeed(null),
      permission: signedIn,
      run,
    })

  const newEntry = (ledgerId: string, state: LedgerState, fields: Record<string, unknown>) =>
    decode(Catalog["entry.record"].success, {
      id: nextId(),
      ledgerId,
      seq: state.entries.length + 1,
      postings: [],
      reversesId: null,
      reason: null,
      commandId: nextId(),
      selfApproved: false,
      ...fields,
    })

  const commands: ReadonlyArray<AnyCommand> = [
    fake("space.create", (input) =>
      Effect.gen(function* () {
        const { actor } = yield* CurrentCommand
        const space = decode(Catalog["space.create"].success.fields.space, {
          id: nextId(),
          orgId: nextId(),
          kind: input.kind,
          slug: input.slug,
          name: input.name,
          status: "open",
        })
        const member = decode(Catalog["member.add"].success, {
          id: nextId(),
          spaceId: space.id,
          handle: input.handle,
          displayName: input.displayName,
          email: null,
          userId: userIdOf(actor),
        })
        const state: SpaceState = { space, members: [member], roles: new Map() }
        if (member.userId !== null) state.roles.set(member.userId, "owner")
        spaces.set(space.id, state)
        const modules = yield* turnOn(state, input.modules ?? ["accounting"])
        return { space, member, modules }
      })),
    fake("module.enable", (input) =>
      Effect.gen(function* () {
        const space = yield* spaceOf(input.spaceId)
        return yield* turnOn(space, [input.module])
      })),
    fake("ledger.open", (input) =>
      Effect.gen(function* () {
        const space = yield* spaceOf(input.spaceId)
        const ledger = decode(Catalog["ledger.open"].success, {
          id: nextId(),
          spaceId: input.spaceId,
          currency: "INR",
          status: "open",
        })
        ledgers.set(ledger.id, { ledger, space, entries: [] })
        return ledger
      })),
    fake("member.add", (input) =>
      Effect.gen(function* () {
        const state = yield* spaceOf(input.spaceId)
        const member = decode(Catalog["member.add"].success, {
          id: nextId(),
          spaceId: input.spaceId,
          handle: input.handle,
          displayName: input.displayName,
          email: input.email,
          userId: null,
        })
        state.members.push(member)
        return member
      })),
    fake("member.update", (input) =>
      Effect.gen(function* () {
        const state = yield* spaceOf(input.spaceId)
        const index = state.members.findIndex((member) => member.id === input.memberId)
        if (index === -1) return yield* new NotFound({ resource: "member", id: input.memberId })
        const member = decode(Catalog["member.update"].success, { ...state.members[index]!, email: input.email })
        state.members[index] = member
        return member
      })),
    fake("member.link", (input) =>
      Effect.gen(function* () {
        const { userId } = yield* CurrentCommand
        const state = yield* spaceOf(input.spaceId)
        const index = state.members.findIndex((member) => member.id === input.memberId)
        if (index === -1) return yield* new NotFound({ resource: "member", id: input.memberId })
        const member = decode(Catalog["member.link"].success, { ...state.members[index]!, userId })
        state.members[index] = member
        return member
      })),
    fake("member.list", (input) => Effect.map(spaceOf(input.spaceId), (state) => [...state.members])),
    fake("role.grant", (input) => Effect.asVoid(spaceOf(input.spaceId))),
    fake("role.revoke", (input) => Effect.asVoid(spaceOf(input.spaceId))),
    fake("role.set", (input) =>
      Effect.gen(function* () {
        const state = yield* spaceOf(input.spaceId)
        const member = state.members.find((m) => m.id === input.memberId)
        if (member === undefined) return yield* new NotFound({ resource: "member", id: input.memberId })
        if (member.userId === null) return
        if (input.role === "participant") state.roles.delete(member.userId)
        else state.roles.set(member.userId, input.role)
      })),
    fake("role.list", (input) =>
      Effect.map(spaceOf(input.spaceId), (state) =>
        decode(
          Catalog["role.list"].success,
          [...state.roles].map(([userId, role]) => ({ userId, roles: [role] })),
        ))),
    fake("entry.record", (input) =>
      Effect.gen(function* () {
        const state = yield* ledgerOf(input.ledgerId)
        const { form } = input
        const entry = newEntry(input.ledgerId, state, {
          date: form.date,
          kind: form._tag,
          payee: form.payee,
          memo: form.memo,
          source: form.source,
          sourceRef: form.sourceRef,
        })
        state.entries.push(entry)
        return entry
      })),
    fake("entry.reverse", (input) =>
      Effect.gen(function* () {
        const state = yield* ledgerOf(input.ledgerId)
        const original = state.entries.find((entry) => entry.id === input.entryId)
        if (original === undefined) return yield* new NotFound({ resource: "entry", id: input.entryId })
        const entry = newEntry(input.ledgerId, state, {
          date: original.date,
          kind: "reversal",
          payee: original.payee,
          memo: original.memo,
          source: "manual",
          sourceRef: null,
          reversesId: original.id,
          reason: input.reason,
        })
        state.entries.push(entry)
        return entry
      })),
    fake("entry.list", (input) =>
      Effect.map(ledgerOf(input.ledgerId), (state) =>
        state.entries
          .filter((entry) => input.afterSeq === undefined || entry.seq > input.afterSeq)
          .slice(0, input.limit ?? Number.MAX_SAFE_INTEGER),
      )),
    fake("balances.get", (input) =>
      Effect.map(ledgerOf(input.ledgerId), () => ({ accounts: [], members: [], settlements: [] }))),
    fake("ledger.insights", (input) =>
      Effect.map(ledgerOf(input.ledgerId), () =>
        decode(Catalog["ledger.insights"].success, {
          entries: 0,
          moneyIn: [],
          spending: [],
          held: { bank: 0, cash: 0 },
          owedByMembers: 0,
          other: 0,
          totals: { moneyIn: 0, spent: 0, left: 0 },
          overTime: { unit: "day", points: [] },
          members: [],
        }))),
    fake("ledger.export", (input) =>
      Effect.map(ledgerOf(input.ledgerId), (state) => ({ journal: `; ${state.space.space.name}\n` }))),
    fake("invite.create", (input) =>
      Effect.gen(function* () {
        yield* spaceOf(input.spaceId)
        const token = `invite-${nextId()}`
        invites.set(token, { spaceId: input.spaceId, memberId: input.memberId })
        return decode(Catalog["invite.create"].success, { inviteId: nextId(), token })
      })),
    fake("invite.claim", (input) =>
      Effect.gen(function* () {
        const invite = invites.get(input.token)
        if (invite === undefined) return yield* new InviteUnusable({ reason: "unknown" })
        invites.delete(input.token)
        return decode(Catalog["invite.claim"].success, invite)
      })),
    fake("invite.revoke", (input) => Effect.asVoid(spaceOf(input.spaceId))),
    fake("command.history", (input) => Effect.map(spaceOf(input.spaceId), () => [])),
  ]
  const catalog: ReadonlyMap<string, AnyCommand> = new Map(commands.map((command) => [command.name, command]))

  const execute = (command: AnyCommand, input: unknown, actor: Actor, options: DispatchOptions | undefined) =>
    Effect.suspend((): Effect.Effect<unknown, unknown> => {
      calls.push({ name: command.name, input, actor, options })
      if (pending !== undefined) {
        const { error } = pending
        pending = undefined
        return Effect.fail(error)
      }
      if (actor._tag === "agent" && command.effects.some((tag) => tag === "post" || tag === "admin")) {
        return Effect.fail(new Forbidden({ action: command.name, object: "agent" }))
      }
      const userId = userIdOf(actor)
      if (userId === null && actor._tag !== "system") return Effect.fail(new Unauthenticated())
      return (command.run(input) as Effect.Effect<unknown, unknown, CurrentCommand>).pipe(
        Effect.provideService(CurrentCommand, {
          id: CommandId.make(nextId()),
          name: command.name,
          actor,
          userId,
          flagSelfApproved: Effect.void,
        }),
      )
    })

  const dispatcher = Dispatcher.of({
    catalog,
    run: (command, input, actor, options) =>
      execute(command, input, actor, options) as Effect.Effect<never, never>,
    dispatch: (name, input, actor, options) =>
      Effect.gen(function* () {
        const command = catalog.get(name)
        if (command === undefined) return yield* new NotFound({ resource: "command", id: name })
        const decoded = yield* Schema.decodeUnknownEffect(command.input)(input).pipe(
          Effect.mapError((error) => new InvalidInput({ message: error.message })),
        )
        return yield* execute(command, decoded, actor, options)
      }),
  })

  // A space as the reader shows it: accounting's view is its ledger.
  const viewOf = (state: SpaceState) => {
    const books = [...ledgers.values()].find((ledger) => ledger.space === state)
    return {
      space: state.space,
      roles: [],
      modules: books === undefined ? {} : { accounting: Schema.encodeSync(Catalog["ledger.open"].success)(books.ledger) },
    }
  }
  const isMemberOf = (actor: Actor) => (state: SpaceState) =>
    state.members.some((member) => member.userId !== null && member.userId === userIdOf(actor))

  const reader = SpaceReader.of({
    list: (actor) => Effect.sync(() => [...spaces.values()].filter(isMemberOf(actor)).reverse().map(viewOf)),
    get: (actor, spaceId) =>
      Effect.suspend(() => {
        const state = spaces.get(spaceId)
        return state !== undefined && isMemberOf(actor)(state)
          ? Effect.succeed(viewOf(state))
          : Effect.fail(new Forbidden({ action: "view", object: `space:${spaceId}` }))
      }),
  })

  const control = FakeDispatcher.of({
    calls: Effect.sync(() => [...calls]),
    failNext: (error) =>
      Effect.sync(() => {
        pending = { error }
      }),
  })

  return { dispatcher, control, reader }
}
