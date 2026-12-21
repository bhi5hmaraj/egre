// dispatch: the one way a command runs (D36). The steps and their order are
// in contract.ts, above DispatcherShape.
import { Authz, heldRolesWith, type TupleKey } from "@egre/authz"
import { CommandLog, Db, Invites, Members, Spaces } from "@egre/db"
import {
  Actor,
  CommandId,
  CommandLogRecord,
  Conflict,
  type EffectTag,
  Forbidden,
  IdempotencyConflict,
  IdempotencyKey,
  Ids,
  InvalidInput,
  type ModuleId,
  NotFound,
  Role,
  type SpaceId,
  Unauthenticated,
  UserId,
} from "@egre/domain"
import { Cause, Clock, Context, Effect, Layer, Option, Ref, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { coreRegistry } from "./commands/index.ts"
import {
  type AnyCommand,
  type Command,
  CurrentCommand,
  type DispatcherShape,
  type DispatchError,
  type DispatchOptions,
  HistoryReader,
  type ModuleCapabilities,
  ModuleSwitch,
  Outbox,
  RoleReader,
  UserDirectory,
} from "./contract.ts"
import { checkModelFiles, checkModules, composeCatalog, type EgreModule } from "./module.ts"
import { AuthzOutbox } from "./outbox.ts"

// Every core service a command body may be given, beside the modules'. Its
// tags decide, at compile time, which of these it may ask for (D37, D55).
type BodyServices =
  | CurrentCommand
  | Ids
  | Spaces
  | Members
  | HistoryReader
  | Outbox
  | Invites
  | UserDirectory
  | RoleReader
  | ModuleSwitch

// The user whose permissions apply (D38, D50). An agent has its person's
// permissions at most (D39); the system has none to check.
const userOf = (actor: Actor): UserId | null => {
  switch (actor._tag) {
    case "user":
      return actor.userId
    case "agent":
      return actor.onBehalfOf
    case "system":
      return null
  }
}

// Effects an agent may not run (D39).
const refusedToAgents = new Set(["post", "admin"])

// A command that writes nothing is not logged and runs READ ONLY.
const isRead = (command: AnyCommand) => command.effects.every((tag) => tag === "read")

// JSON with sorted keys, so that two encodings of the same value compare
// equal whatever order jsonb gave the keys.
const canonicalJson = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v)

// Where in an encoded input a string holds text that Postgres cannot store as
// given: NUL (U+0000), which text and jsonb refuse, or half of a surrogate
// pair, which is not Unicode at all. Undefined when there is none. Keys are
// checked as well as values.
const badTextAt = (value: unknown, path: string): string | undefined => {
  if (typeof value === "string") return /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value) ? path : undefined
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const at = badTextAt(value[i], `${path}[${i}]`)
      if (at !== undefined) return at
    }
    return undefined
  }
  if (value !== null && typeof value === "object") {
    for (const [key, v] of Object.entries(value)) {
      const at = badTextAt(key, path) ?? badTextAt(v, `${path}.${key}`)
      if (at !== undefined) return at
    }
  }
  return undefined
}

// Step 1, after the schema: every string of the input is text Postgres can
// store, so a bad character is InvalidInput here and not a database error
// inside the command (D54). One check for every command and every edge.
const checkText = (encodedInput: unknown) => {
  const at = badTextAt(encodedInput, "input")
  return at === undefined
    ? Effect.void
    : Effect.fail(new InvalidInput({ message: `${at} holds a NUL character or a broken surrogate pair` }))
}

const decodeKey = (key: string | undefined) =>
  Schema.decodeUnknownEffect(Schema.UndefinedOr(IdempotencyKey))(key).pipe(
    Effect.mapError(() => new InvalidInput({ message: "An Idempotency-Key is 1 to 255 printable ASCII characters" })),
  )

// What the command log keeps of a sensitive field.
export const redacted = "[redacted]"

// The encoded value with the named top-level fields replaced by "[redacted]".
const redact = (value: unknown, fields: ReadonlyArray<string> | undefined): unknown =>
  fields === undefined || fields.length === 0 || value === null || typeof value !== "object" || Array.isArray(value)
    ? value
    : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fields.includes(k) ? redacted : v]))

// The failures dispatch itself raises, for encoding a failed log row.
const dispatchErrors: ReadonlyArray<Schema.Top> = [
  Forbidden,
  InvalidInput,
  NotFound,
  IdempotencyConflict,
  Unauthenticated,
]

// The error column of a failed log row: a typed failure encoded with its own
// schema, or the defect as text.
const errorJson = (command: AnyCommand, cause: Cause.Cause<unknown>): unknown => {
  const failure = Cause.findErrorOption(cause)
  if (Option.isSome(failure)) {
    const error = failure.value
    const schema = [...command.errors, ...dispatchErrors].find((s) => Schema.is(s)(error))
    if (schema !== undefined) return Schema.encodeUnknownSync(schema as Schema.Codec<unknown, unknown>)(error)
    const tag = typeof error === "object" && error !== null && "_tag" in error ? String(error._tag) : "Unknown"
    return { _tag: tag }
  }
  return { _tag: "Defect", message: String(Cause.squash(cause)) }
}

const now = Effect.map(Clock.currentTimeMillis, (ms) => new Date(ms))

// The failures of a nested command that its parent passes on as its own
// (ModuleSwitch.enable): dispatch's, and the ones turning a module on has.
const passedOn: ReadonlyArray<Schema.Top> = [...dispatchErrors, Conflict]
const isPassedOn = Schema.is(Schema.Union(passedOn))

// The command that runs a nested one (D76): its id, its actor, and what the
// nested command adds to it. The nested command's queued tuples count for
// the parent's permission checks and roles, and the parent drains the
// outbox once it commits.
interface Parent {
  readonly id: CommandId
  readonly actor: Actor
  readonly written: Ref.Ref<ReadonlyArray<TupleKey>>
  readonly enqueued: Ref.Ref<boolean>
}

// What the app composes beside the catalog, for turning modules on (D76):
// each module's `enable` command, if it has one, and the modules a new space
// gets when its creator names none.
export interface ModuleSetup {
  readonly enables: ReadonlyMap<string, string | undefined>
  readonly defaults: ReadonlyArray<ModuleId>
}
const noModules: ModuleSetup = { enables: new Map(), defaults: [] }

const traceId = Effect.currentSpan.pipe(
  Effect.map((span): string | null => span.traceId),
  Effect.orElseSucceed(() => null),
)

// `catalog` is the composed catalog, and `moduleServices` the services every
// module's layer built. A body gets both; its type allows only what its tags
// unlock. `moduleOf` names the module of each module command, for the
// command log; a core command is not in it. `heldRoles` are the roles the
// log lists (D50): the core's and the modules' (`heldRolesWith`).
// `setup` says how each module is turned on in a space.
export const makeDispatcher = Effect.fnUntraced(function* (
  catalog: ReadonlyMap<string, AnyCommand>,
  moduleServices: Context.Context<never>,
  moduleOf: ReadonlyMap<string, string> = new Map(),
  heldRoles: ReadonlyArray<string> = heldRolesWith([]),
  setup: ModuleSetup = noModules,
) {
  const db = yield* Db
  const sql = yield* SqlClient.SqlClient
  const log = yield* CommandLog
  const spaces = yield* Spaces
  const members = yield* Members
  const invites = yield* Invites
  const ids = yield* Ids
  const authz = yield* Authz
  const outbox = yield* AuthzOutbox
  const directory = yield* UserDirectory

  // The users named by `user:<id>` tuples. `user:*` is no one in particular.
  const usersOf = (tuples: ReadonlyArray<TupleKey>): ReadonlyArray<UserId> =>
    tuples.flatMap((t) => (t.user.startsWith("user:") && t.user !== "user:*" ? [UserId.make(t.user.slice(5))] : []))

  const roleReader = RoleReader.of({
    owners: Effect.fn("RoleReader.owners")(function* (spaceId: SpaceId) {
      const object = `space:${spaceId}`
      const direct = yield* authz.read({ relation: "owner", object })
      // owner: [user] or admin from org; an org's admin: [user] or owner.
      const orgs = (yield* authz.read({ relation: "org", object })).map((t) => t.user)
      const viaOrg = yield* Effect.forEach(orgs, (org) =>
        Effect.all([authz.read({ relation: "admin", object: org }), authz.read({ relation: "owner", object: org })]))
      return { direct: usersOf(direct), throughOrg: [...new Set(usersOf(viaOrg.flat(2)))] }
    }),
    direct: Effect.fn("RoleReader.direct")(function* (spaceId: SpaceId) {
      const tuples = yield* authz.read({ object: `space:${spaceId}` })
      return [...new Set(usersOf(tuples))].sort().flatMap((userId) => {
        const roles = Role.literals.filter((role) =>
          tuples.some((t) => t.relation === role && t.user === `user:${userId}`)
        )
        return roles.length === 0 ? [] : [{ userId, roles }]
      })
    }),
  })

  const services = Context.make(Ids, ids).pipe(
    Context.merge(moduleServices),
    Context.add(Spaces, spaces),
    Context.add(Members, members),
    Context.add(Invites, invites),
    Context.add(UserDirectory, directory),
    Context.add(RoleReader, roleReader),
    Context.add(
      HistoryReader,
      HistoryReader.of({
        get: log.get,
        listForSpace: log.listForSpace,
        rowChanges: log.rowChanges,
        rowChangesForSpace: log.rowChangesForSpace,
      }),
    ),
  )

  // The space a command acts in, from its input and, once it has run, its
  // result (contract.ts, scopeOf). Run with the services a read may use.
  const scopeOf = (command: AnyCommand, input: unknown, result: unknown) =>
    Effect.provideContext(
      command.scopeOf(input, result) as Effect.Effect<SpaceId | null, never, BodyServices>,
      services as Context.Context<BodyServices>,
    )

  // D50: the roles the user holds in the space.
  const rolesIn = (userId: UserId | null, spaceId: SpaceId | null, written?: ReadonlyArray<TupleKey>) =>
    userId === null || spaceId === null
      ? Effect.succeed<ReadonlyArray<string>>([])
      : authz.roles(userId, spaceId, heldRoles, written === undefined ? undefined : { contextualTuples: written })

  // The first successful run of this actor with this key, if any.
  const findByKey = (actor: Actor, key: string) => log.findByIdempotencyKey(actor, key)

  // Step 4: the first result of the same command and input, or
  // IdempotencyConflict when the key was used for something else.
  const replay = <A>(command: AnyCommand, actor: Actor, key: string, input: unknown) =>
    Effect.gen(function* () {
      const found = yield* findByKey(actor, key)
      if (Option.isNone(found)) return Option.none<A>()
      const first = found.value
      if (first.name !== command.name || canonicalJson(first.input) !== canonicalJson(redact(input, command.sensitive?.input))) {
        return yield* new IdempotencyConflict({ key })
      }
      // A void result is stored as null.
      const decode = Schema.decodeUnknownEffect(command.success as Schema.Codec<A, unknown>)
      const result = yield* decode(first.result).pipe(
        Effect.catch((e) => (first.result === null ? decode(undefined) : Effect.fail(e))),
        Effect.orDie,
      )
      return Option.some(result)
    })

  // Steps 2 and 3. A nested command's check counts the tuples its parent
  // has queued, such as the owner a new space has (D76).
  const authorize = (
    command: AnyCommand,
    input: unknown,
    actor: Actor,
    userId: UserId | null,
    written: ReadonlyArray<TupleKey> = [],
  ) =>
    Effect.gen(function* () {
      if (actor._tag === "agent") {
        const refused = command.effects.find((tag) => refusedToAgents.has(tag))
        if (refused !== undefined) return yield* new Forbidden({ action: refused, object: `command:${command.name}` })
      }
      const permission = command.permission
      switch (permission._tag) {
        case "SignedIn":
          if (userId === null) return yield* new Unauthenticated()
          return
        case "Check": {
          if (userId === null) return
          const { relation, object } = permission.check(input)
          return yield* authz.require(userId, relation, object, written.length === 0 ? undefined : { contextualTuples: written })
        }
      }
    })

  // D76: a module's command runs only in a space that has turned the module
  // on (Forbidden). A command that names no space, such as one on a ledger
  // that does not exist, is left to its permission check and its body.
  const requireModuleOn = (command: AnyCommand, spaceId: SpaceId | null) =>
    Effect.gen(function* () {
      const module = moduleOf.get(command.name)
      if (module === undefined || spaceId === null) return
      const on = yield* spaces.modules(spaceId)
      if (!on.includes(module as ModuleId)) {
        return yield* new Forbidden({ action: `module:${module}`, object: `space:${spaceId}` })
      }
    })

  // ModuleSwitch for one running command, the parent of the module's
  // `enable` command (contract.ts).
  const moduleSwitch = (parent: Parent) =>
    ModuleSwitch.of({
      defaults: setup.defaults,
      enable: (spaceId, module) =>
        Effect.gen(function* () {
          if (!setup.enables.has(module)) {
            return yield* new InvalidInput({ message: `There is no module "${module}"` })
          }
          yield* spaces.enableModule(spaceId, module)
          const name = setup.enables.get(module)
          if (name === undefined) return null
          const command = catalog.get(name)!
          const input = yield* Schema.decodeUnknownEffect(command.input as Schema.Codec<unknown, unknown>)({ spaceId }).pipe(
            Effect.orDie,
          )
          const result = yield* execute<unknown, unknown>(command, input, parent.actor, {}, parent)
          return yield* Schema.encodeUnknownEffect(command.success as Schema.Codec<unknown, unknown>)(result).pipe(
            Effect.orDie,
          )
        }).pipe(
          Effect.catchIf((e) => !isPassedOn(e), Effect.die),
        ) as Effect.Effect<unknown, InvalidInput | Conflict | NotFound | DispatchError>,
    })

  // Step 6, with the services for one command id.
  const body = <A, E>(command: AnyCommand, input: unknown, id: CommandId, actor: Actor, userId: UserId | null) =>
    Effect.gen(function* () {
      const selfApproved = yield* Ref.make(false)
      const enqueued = yield* Ref.make(false)
      // The tuples the command queued for writing, to count its own grants
      // in the roles of a command whose space is known only from its result.
      // A nested command's count too (D76).
      const written = yield* Ref.make<ReadonlyArray<TupleKey>>([])
      const context = services.pipe(
        Context.add(ModuleSwitch, moduleSwitch({ id, actor, written, enqueued })),
        Context.add(
          CurrentCommand,
          CurrentCommand.of({
            id,
            name: command.name,
            actor,
            userId,
            flagSelfApproved: Ref.set(selfApproved, true),
          }),
        ),
        Context.add(
          Outbox,
          Outbox.of({
            enqueue: (changes) =>
              (changes.writes?.length ?? 0) + (changes.deletes?.length ?? 0) === 0
                ? Effect.void
                : outbox.enqueue(changes).pipe(
                  Effect.andThen(Ref.set(enqueued, true)),
                  Effect.andThen(Ref.update(written, (w) => [...w, ...(changes.writes ?? [])])),
                ),
          }),
        ),
      )
      const run = command.run(input) as Effect.Effect<A, E, BodyServices>
      const result = yield* Effect.provideContext(run, context)
      return {
        result,
        selfApproved: yield* Ref.get(selfApproved),
        enqueued: yield* Ref.get(enqueued),
        written: yield* Ref.get(written),
      }
    })

  // `parent`: the command this one runs nested in, in its transaction (D76).
  // A nested command is not replayed by key, does not drain the outbox (its
  // parent does once it commits), and is not logged when it fails: its
  // parent fails with it, and the parent's failure is logged.
  const execute = <A, E>(
    command: AnyCommand,
    input: unknown,
    actor: Actor,
    options: DispatchOptions,
    parent?: Parent,
  ): Effect.Effect<A, E | DispatchError> =>
    Effect.gen(function* () {
      const encodedInput = yield* Schema.encodeUnknownEffect(command.input as Schema.Codec<unknown, unknown>)(input).pipe(
        Effect.mapError((e) => new InvalidInput({ message: e.message })),
      )
      yield* checkText(encodedInput)
      const key = yield* decodeKey(options.idempotencyKey)
      const userId = userOf(actor)
      const id = CommandId.make(yield* ids.next)

      if (isRead(command)) {
        yield* authorize(command, input, actor, userId)
        const { result } = yield* db.transaction(
          Effect.andThen(sql`SET TRANSACTION READ ONLY`.pipe(Effect.orDie), body<A, E>(command, input, id, actor, userId)),
        )
        return result
      }

      // The space as the input names it. A command that makes its space
      // (space.create) or finds it from a token (invite.claim) names it only
      // in its result; a failed run of it is logged without one.
      const spaceId = yield* scopeOf(command, input, undefined)
      const startedAt = yield* now
      const parentWritten = parent === undefined ? undefined : yield* Ref.get(parent.written)
      // D50: the roles held when the command ran, kept even if they change.
      const roles = [...(yield* rolesIn(userId, spaceId, parentWritten))]
      const row = {
        id,
        name: command.name,
        module: moduleOf.get(command.name) ?? null,
        spaceId,
        actor,
        roles,
        input: redact(encodedInput, command.sensitive?.input),
        effects: command.effects,
        requestId: options.requestId ?? null,
        idempotencyKey: key ?? null,
        traceId: yield* traceId,
        startedAt,
        parentId: parent?.id ?? null,
      }

      const commit = Effect.gen(function* () {
        const { result, selfApproved, enqueued, written } = yield* body<A, E>(command, input, id, actor, userId)
        if (parent !== undefined) {
          yield* Ref.update(parent.written, (w) => [...w, ...written])
          if (enqueued) yield* Ref.set(parent.enqueued, true)
        }
        // The space the result names. If the input did not name it, the
        // user held no role there before the command; the roles logged are
        // the ones the command gave them (its own tuples counted, D50), such
        // as owner for space.create or admin for an admin invite's claim.
        const resultSpace = yield* scopeOf(command, input, result)
        const rolesAfter = resultSpace === spaceId ? roles : [...(yield* rolesIn(userId, resultSpace, written))]
        const encoded = yield* Schema.encodeUnknownEffect(command.success as Schema.Codec<unknown, unknown>)(result).pipe(
          Effect.orDie,
        )
        yield* log.record(
          new CommandLogRecord({
            ...row,
            status: "succeeded",
            result: encoded === undefined ? null : redact(encoded, command.sensitive?.result),
            error: null,
            spaceId: resultSpace,
            roles: rolesAfter,
            selfApproved,
            finishedAt: yield* now,
          }),
        )
        return { result, enqueued }
      })

      if (parent !== undefined) {
        yield* authorize(command, input, actor, userId, parentWritten)
        yield* requireModuleOn(command, spaceId)
        const { result } = yield* db.withCommand(id)(commit)
        return result
      }

      const attempt = Effect.gen(function* () {
        yield* authorize(command, input, actor, userId)
        yield* requireModuleOn(command, spaceId)
        if (key !== undefined) {
          const first = yield* replay<A>(command, actor, key, encodedInput)
          if (Option.isSome(first)) return first.value
        }
        const { result, enqueued } = yield* db.withCommand(id)(commit).pipe(
          // Another run with the same key committed first: converge on its
          // result, and drain, so its tuples are in OpenFGA when we return.
          Effect.catchIf(
            (e): e is IdempotencyConflict => e instanceof IdempotencyConflict && key !== undefined,
            (conflict) =>
              replay<A>(command, actor, key!, encodedInput).pipe(
                Effect.flatMap(Option.match({
                  onNone: () => Effect.fail(conflict),
                  onSome: (first) => Effect.succeed({ result: first, enqueued: true }),
                })),
              ),
          ),
        )
        // Step 8. The command has committed; if OpenFGA is down, the
        // background drain delivers the tuples later.
        if (enqueued) {
          yield* outbox.drain.pipe(
            Effect.catchCause((cause) => Effect.logWarning("The authz outbox did not drain after a command", cause)),
          )
        }
        return result
      })

      return yield* attempt.pipe(
        Effect.tapCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.gen(function* () {
              yield* db.transaction(
                log.record(
                  new CommandLogRecord({
                    ...row,
                    status: "failed",
                    result: null,
                    error: errorJson(command, cause),
                    selfApproved: false,
                    finishedAt: yield* now,
                  }),
                ),
              )
            }).pipe(Effect.catchCause((c) => Effect.logError("Could not log a failed command", c))),
        ),
      )
    }).pipe(
      Effect.withSpan(command.name, { attributes: { "egre.actor": actor._tag } }),
    ) as Effect.Effect<A, E | DispatchError>

  const run = <Name extends string, Tags extends EffectTag, I, IE, A, AE, E, M extends ModuleCapabilities>(
    command: Command<Name, Tags, I, IE, A, AE, E, M>,
    input: I,
    actor: Actor,
    options: DispatchOptions = {},
  ) => execute<A, E>(command as unknown as AnyCommand, input, actor, options)

  const dispatch = (name: string, raw: unknown, actor: Actor, options: DispatchOptions = {}) =>
    Effect.gen(function* () {
      const command = catalog.get(name)
      if (command === undefined) return yield* new NotFound({ resource: "command", id: name })
      const input = yield* Schema.decodeUnknownEffect(command.input as Schema.Codec<unknown, unknown>)(raw).pipe(
        Effect.mapError((e) => new InvalidInput({ message: e.message })),
      )
      return yield* execute<unknown, unknown>(command, input, actor, options)
    })

  return Dispatcher.of({ catalog, run, dispatch })
})

export class Dispatcher extends Context.Service<Dispatcher, DispatcherShape>()("egre/commands/Dispatcher") {
  // The core's commands and every module's (D76), over the core's database
  // services, Authz and a UserDirectory. Builds each module's layer for its
  // commands. Dies at startup when two commands share a name, or when
  // fga.mod does not list a module's permission model. Also provides
  // AuthzOutbox, so the app can drain it in the background. Keep the layer
  // in a constant: each call builds a new Dispatcher.
  // `defaultModules` are the ids of the modules a new space turns on when
  // its creator names none (D76): the app's choice, not the core's.
  static readonly layer = (
    modules: ReadonlyArray<EgreModule>,
    options: { readonly defaultModules?: ReadonlyArray<string> } = {},
  ) =>
    Layer.effect(
      Dispatcher,
      Effect.gen(function* () {
        const catalog = yield* composeCatalog(Object.values(coreRegistry), modules).pipe(Effect.orDie)
        yield* checkModelFiles(modules).pipe(Effect.orDie)
        const defaults = options.defaultModules ?? []
        yield* checkModules(modules, defaults).pipe(Effect.orDie)
        const setup: ModuleSetup = {
          enables: new Map(modules.map((m) => [m.id, m.enable] as const)),
          defaults: defaults as ReadonlyArray<ModuleId>,
        }
        const moduleLayers = modules.reduce(
          (all, module) => Layer.merge(all, module.layer),
          Layer.empty as EgreModule["layer"],
        )
        const moduleOf = new Map(modules.flatMap((m) => m.commands.map((c) => [c.name, m.id] as const)))
        const heldRoles = heldRolesWith(modules.flatMap((m) => m.roles))
        return yield* makeDispatcher(catalog, yield* Layer.build(moduleLayers), moduleOf, heldRoles, setup)
      }),
    ).pipe(Layer.provideMerge(AuthzOutbox.layer))
}
