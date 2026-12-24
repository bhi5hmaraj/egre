// The shape every command has, and what dispatch promises (D36, D37, D39, D51).
// Wave 2 implements dispatch, the outbox and the first commands against this
// file. Change it only with the lead (D70).
import type { FgaObject, RelationsOf, TupleKey } from "@egre/authz"
import type { CommandLog, Invites, Members, Spaces } from "@egre/db"

import {
  type Actor,
  type CommandId,
  type Conflict,
  type EffectTag,
  type Email,
  type Ids,
  Forbidden,
  type IdempotencyConflict,
  type InvalidInput,
  type ModuleId,
  type NotFound,
  type Role,
  type SpaceId,
  type Unauthenticated,
  type UserId,
} from "@egre/domain"
import { Context, type Effect, type Option, type Schema } from "effect"

// ---------------------------------------------------------------------------
// Services a command body may use

// The command being run. dispatch provides it.
export class CurrentCommand extends Context.Service<CurrentCommand, {
  readonly id: CommandId
  readonly name: string
  readonly actor: Actor
  // The user whose permissions apply: the user, or the user an agent acts
  // for. None for a system job.
  readonly userId: UserId | null
  // D51: the person running the command approves a change that is their
  // own, such as money they spent that they post themselves (accounting
  // decides when). The flag goes into the command log, where reviewers look
  // for it; the module keeps its own copy, as on an entry.
  readonly flagSelfApproved: Effect.Effect<void>
}>()("egre/commands/CurrentCommand") {}

// The audit trail, read-only. For `command.history` (D40).
export class HistoryReader extends Context.Service<HistoryReader, Pick<
  CommandLog["Service"],
  "get" | "listForSpace" | "rowChanges" | "rowChangesForSpace"
>>()("egre/commands/HistoryReader") {}

// Permission tuples to send to OpenFGA after commit (D31). A command enqueues
// them inside its transaction; they are built with `Tuples` from
// @egre/authz. The full TupleKey, so that a condition (an auditor's expiry)
// survives the trip through the outbox table.
export type TupleChange = TupleKey
export class Outbox extends Context.Service<Outbox, {
  readonly enqueue: (changes: {
    readonly writes?: ReadonlyArray<TupleChange>
    readonly deletes?: ReadonlyArray<TupleChange>
  }) => Effect.Effect<void>
}>()("egre/commands/Outbox") {}

// The email address each user signed up with (D48). The core does not know
// the sign-in provider: the app provides this from it, and tests from
// @egre/commands/testing. None for a user it does not know.
export class UserDirectory extends Context.Service<UserDirectory, {
  readonly emailOf: (userId: UserId) => Effect.Effect<Option.Option<Email>>
  // The user who proved at sign-in that this address is theirs, compared
  // without case (D79, D81). None when no one has: an address no one signed
  // in with, or one that was never verified.
  readonly userWithEmail: (email: Email) => Effect.Effect<Option.Option<UserId>>
}>()("egre/commands/UserDirectory") {}

// Who holds a role, as OpenFGA has it now (D50). For the rules about roles
// that a permission check cannot express, such as keeping an owner.
export class RoleReader extends Context.Service<RoleReader, {
  // The users who own the space, as core.fga defines owner: by an owner
  // tuple on it (direct), or as an admin or owner of its org.
  readonly owners: (spaceId: SpaceId) => Effect.Effect<{
    readonly direct: ReadonlyArray<UserId>
    readonly throughOrg: ReadonlyArray<UserId>
  }>
  // The users with a tuple of their own for an app role on the space (D46),
  // with those roles in the order owner, admin, participant. Not a role
  // through another (an owner is also admin), an org, or a member.
  readonly direct: (spaceId: SpaceId) => Effect.Effect<ReadonlyArray<{
    readonly userId: UserId
    readonly roles: ReadonlyArray<Role>
  }>>
}>()("egre/commands/RoleReader") {}

// Turns modules on in a space (D76). The core names no module: the app
// composes them, and says which a new space gets.
export class ModuleSwitch extends Context.Service<ModuleSwitch, {
  // The modules a new space turns on when its creator names none: the app's
  // choice (`Dispatcher.layer`).
  readonly defaults: ReadonlyArray<ModuleId>
  // Turns the module on in the space for the running command. It records
  // the module in space_modules, then runs the module's `enable` command, if
  // it has one, through dispatch: a nested command in this transaction, run
  // as this command's actor, with its own command id and a log row that
  // names this command as its parent. Returns what that command returned,
  // encoded with its success schema; null for a module with nothing to set
  // up. InvalidInput: no module has this id. Conflict: it is on already.
  // NotFound: there is no such space. The nested command's own failures, of
  // these kinds or dispatch's, pass through; any other is a defect.
  readonly enable: (
    spaceId: SpaceId,
    module: ModuleId,
  ) => Effect.Effect<unknown, InvalidInput | Conflict | NotFound | DispatchError>
}>()("egre/commands/ModuleSwitch") {}

// What each effect tag lets a command use (D37, D55). Reads run in a READ ONLY
// transaction, so Spaces and Members cannot write from a read command even
// though the services have write methods.
type Base = CurrentCommand | Ids | Spaces | Members | HistoryReader
export interface Capabilities {
  // RoleReader: role.list shows who holds which role (D82). It only reads
  // OpenFGA.
  readonly read: Base | RoleReader
  // UserDirectory: member.add links a member to the person with its email (D81).
  readonly draft: Base | Outbox | UserDirectory
  readonly post: Base | Outbox
  readonly admin: Base | Outbox | Invites | UserDirectory | RoleReader | ModuleSwitch
  readonly external: Base
  readonly spend: Base
}

// What a module's own services add to each tag (D76). A module declares one,
// such as accounting's: `post` unlocks the service that appends to its books.
// It defines its commands with `defineCommandFor<ItsCapabilities>()`. A tag
// it leaves out adds nothing.
export type ModuleCapabilities = { readonly [T in EffectTag]?: unknown }
// A core command's: no module services.
export type NoModuleCapabilities = Record<never, never>

export type ServicesFor<T extends EffectTag, M extends ModuleCapabilities = NoModuleCapabilities> =
  | Capabilities[T]
  | M[T & keyof M]

// ---------------------------------------------------------------------------
// Who may run a command

// A relation the user must hold on an object, taken from the input.
export interface Check<I> {
  readonly _tag: "Check"
  readonly check: (input: I) => { readonly relation: string; readonly object: FgaObject }
}
// Any signed-in user, such as `invite.claim` or `space.create`. The body
// decides the rest.
export interface SignedIn {
  readonly _tag: "SignedIn"
}
export type Permission<I> = Check<I> | SignedIn

// The object may be of a core type or of a module's (D76).
export const check = <O extends FgaObject, I>(
  relation: NoInfer<RelationsOf<O>>,
  object: (input: I) => O,
): Check<I> => ({ _tag: "Check", check: (input) => ({ relation, object: object(input) }) })
export const signedIn: SignedIn = { _tag: "SignedIn" }

// ---------------------------------------------------------------------------
// A command

export interface Command<
  Name extends string,
  Tags extends EffectTag,
  I,
  IE,
  A,
  AE,
  E,
  M extends ModuleCapabilities = NoModuleCapabilities,
> {
  readonly name: Name
  readonly doc: string
  readonly effects: ReadonlyArray<Tags>
  readonly input: Schema.Codec<I, IE>
  readonly success: Schema.Codec<A, AE>
  // The typed failures callers branch on. Each is a Schema.TaggedError.
  readonly errors: ReadonlyArray<Schema.Top>
  // The space the command acts in, for the command log and the roles it
  // records (D40, D50). A core command names it in its input. A module's
  // command names its own object, such as a ledger, and finds the object's
  // space with the services a read may use; none when there is no such
  // object. Called with the result once the body has run, and with
  // undefined before it and for a failed run, so a command that learns its
  // space in the body (space.create, invite.claim) can name it from the
  // result.
  readonly scopeOf: (
    input: I,
    result: A | undefined,
  ) => Effect.Effect<SpaceId | null, never, Exclude<ServicesFor<"read", M>, CurrentCommand>>
  // Fields of the encoded input and result that are secrets, such as an
  // invite token (D48). dispatch writes "[redacted]" for them in the command
  // log, which is insert-only and shown by command.history (D40, D41). An
  // idempotent replay returns the logged result, so it shows "[redacted]"
  // too, and the replay check compares inputs without them.
  readonly sensitive?: {
    readonly input?: ReadonlyArray<keyof IE & string>
    readonly result?: ReadonlyArray<keyof AE & string>
  }
  readonly permission: Permission<I>
  readonly run: (input: I) => Effect.Effect<A, E, ServicesFor<Tags, M>>
}

// Infers the types, and rejects a body that uses a service its tags do not
// allow, the core's or the module's: a `read` command that asks for a
// service its tag does not unlock, such as Invites or a module's writer of
// its insert-only record, does not compile.
export const defineCommandFor = <M extends ModuleCapabilities>() =>
<
  const Name extends string,
  const Tags extends EffectTag,
  I,
  IE,
  A,
  AE,
  E,
>(command: Command<Name, Tags, I, IE, A, AE, E, M>): Command<Name, Tags, I, IE, A, AE, E, M> => command

// The core's commands use only the core's services.
export const defineCommand = defineCommandFor<NoModuleCapabilities>()

// biome-ignore lint: any is the honest type of "some command"
export type AnyCommand = Command<string, EffectTag, any, any, any, any, any, any>

// ---------------------------------------------------------------------------
// dispatch

export interface DispatchOptions {
  // Checked by dispatch against the IdempotencyKey brand (InvalidInput).
  readonly idempotencyKey?: string
  readonly requestId?: string
}

// What dispatch itself can fail with, beside the command's own errors.
export type DispatchError = Forbidden | InvalidInput | NotFound | IdempotencyConflict | Unauthenticated

// dispatch, in this order (D36):
//  1. Find the command (NotFound) and decode the input (InvalidInput). Every
//     string of the input must be text Postgres stores as given: no NUL, no
//     broken surrogate pair (InvalidInput). The idempotency key must be an
//     IdempotencyKey (InvalidInput). Invalid input is not logged.
//  2. Refuse `post` and `admin` commands from an agent (Forbidden, D39).
//  3. Check the permission in OpenFGA for the actor's user (Forbidden). A
//     system actor skips the check and is logged as itself. A `SignedIn`
//     command refuses a system actor (Unauthenticated): it needs a person.
//     A module's write command runs only in a space that has turned the
//     module on (Forbidden, D76), when its space is known before it runs.
//  4. With an idempotency key, return the first result of the same input, or
//     fail with IdempotencyConflict for different input (D32).
//  5. Open one transaction under a new command id (Db.withCommand). Reads run
//     READ ONLY and are not logged.
//  6. Run the body with the services its tags allow.
//  7. Write the command log row, with the command's module, the space from
//     scopeOf(input, result), the roles the user held there (D50) and the
//     command's sensitive fields redacted, then commit. The roles are looked
//     up before the body. When only the result names the space, they are
//     looked up after the body, with the command's own queued writes
//     counted: the roles it gave.
//  8. Send the outbox to OpenFGA and wait for it, so the caller sees its own
//     permission changes (D31).
//  A failure of a write command after step 1 rolls back and writes a
//  `failed` command log row in a separate transaction, so attempts are
//  audited too.
//
//  A command may run another through ModuleSwitch (D76). That nested command
//  goes through the same steps, as the same actor, with the tuples its parent
//  has queued counted in its check and roles, in its parent's transaction
//  (a savepoint), under its own command id, with a log row that names its
//  parent. Its parent drains the outbox after commit; if it fails, its parent
//  fails with it and only the parent's failure is logged.
//
// The service tag and its layer live in dispatch.ts, next to the code that
// builds them: the layer needs every command, and the commands need this file.
export interface DispatcherShape {
  readonly catalog: ReadonlyMap<string, AnyCommand>
  // Typed entry, for code and tests that hold the command.
  readonly run: <Name extends string, Tags extends EffectTag, I, IE, A, AE, E, M extends ModuleCapabilities>(
    command: Command<Name, Tags, I, IE, A, AE, E, M>,
    // The command decides the input type, not the literal passed here.
    input: NoInfer<I>,
    actor: Actor,
    options?: DispatchOptions,
  ) => Effect.Effect<A, E | DispatchError>
  // Untyped entry, for HTTP and MCP: the name and raw JSON input. Succeeds
  // with the command's result as its Type; encode it with the catalog's
  // success schema.
  readonly dispatch: (
    name: string,
    input: unknown,
    actor: Actor,
    options?: DispatchOptions,
  ) => Effect.Effect<unknown, unknown>
}

export { Forbidden }
