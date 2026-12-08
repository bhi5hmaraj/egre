// The shape every command has, and what dispatch promises (D36, D37, D39, D51).
// Wave 2 implements dispatch, the outbox and the first commands against this
// file. Change it only with the lead (D70).
import type { FgaObject, FgaType, RelationOf } from "@egre/authz"
import type { Books, Invites, Ledgers, Members } from "@egre/db"
import type { Ids } from "@egre/db"
import {
  type Actor,
  type CommandId,
  type EffectTag,
  Forbidden,
  type IdempotencyConflict,
  type InvalidInput,
  type NotFound,
  type Unauthenticated,
  type UserId,
} from "@egre/domain"
import { Context, type Effect, type Schema } from "effect"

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
  // D51: the command posted money that the same person approves. The flag
  // goes into the command log and onto the entry.
  readonly flagSelfApproved: Effect.Effect<void>
}>()("egre/commands/CurrentCommand") {}

// A read-only view of the books. Every command may read.
export class BooksReader extends Context.Service<BooksReader, Pick<
  Books["Service"],
  "get" | "list" | "accountBalances" | "memberBalances"
>>()("egre/commands/BooksReader") {}

// Permission tuples to send to OpenFGA after commit (D31). A command enqueues
// them inside its transaction. The outbox table and sender are wave 2.
export interface TupleChange {
  readonly user: string
  readonly relation: string
  readonly object: string
}
export class Outbox extends Context.Service<Outbox, {
  readonly enqueue: (changes: {
    readonly writes?: ReadonlyArray<TupleChange>
    readonly deletes?: ReadonlyArray<TupleChange>
  }) => Effect.Effect<void>
}>()("egre/commands/Outbox") {}

// What each effect tag lets a command use (D37, D55). Reads run in a READ ONLY
// transaction, so Ledgers and Members cannot write from a read command even
// though the services have write methods.
type Base = CurrentCommand | Ids | Ledgers | Members | BooksReader
export interface Capabilities {
  readonly read: Base
  readonly draft: Base | Outbox
  readonly post: Base | Outbox | Books
  readonly admin: Base | Outbox | Invites
  readonly external: Base
  readonly spend: Base
}
export type ServicesFor<T extends EffectTag> = Capabilities[T]

// ---------------------------------------------------------------------------
// Who may run a command

// A relation the user must hold on an object, taken from the input.
export interface Check<I> {
  readonly _tag: "Check"
  readonly check: (input: I) => { readonly relation: string; readonly object: FgaObject<FgaType> }
}
// Any signed-in user, such as `invite.claim` or `event.create`. The body
// decides the rest.
export interface SignedIn {
  readonly _tag: "SignedIn"
}
export type Permission<I> = Check<I> | SignedIn

export const check = <T extends FgaType, I>(
  relation: RelationOf<T>,
  object: (input: I) => FgaObject<T>,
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
> {
  readonly name: Name
  readonly doc: string
  readonly effects: ReadonlyArray<Tags>
  readonly input: Schema.Codec<I, IE>
  readonly success: Schema.Codec<A, AE>
  // The typed failures callers branch on. Each is a Schema.TaggedError.
  readonly errors: ReadonlyArray<Schema.Top>
  // The ledger the command touches, for the command log and row_changes.
  readonly ledgerOf: (input: I) => string | null
  readonly permission: Permission<I>
  readonly run: (input: I) => Effect.Effect<A, E, ServicesFor<Tags>>
}

// Infers the types, and rejects a body that uses a service its tags do not
// allow: a `read` command that asks for Books does not compile.
export const defineCommand = <
  const Name extends string,
  const Tags extends EffectTag,
  I,
  IE,
  A,
  AE,
  E,
>(command: Command<Name, Tags, I, IE, A, AE, E>): Command<Name, Tags, I, IE, A, AE, E> => command

// biome-ignore lint: any is the honest type of "some command"
export type AnyCommand = Command<string, EffectTag, any, any, any, any, any>

// ---------------------------------------------------------------------------
// dispatch

export interface DispatchOptions {
  readonly idempotencyKey?: string
  readonly requestId?: string
}

// What dispatch itself can fail with, beside the command's own errors.
export type DispatchError = Forbidden | InvalidInput | NotFound | IdempotencyConflict | Unauthenticated

// dispatch, in this order (D36):
//  1. Find the command (NotFound) and decode the input (InvalidInput).
//  2. Refuse `post` and `admin` commands from an agent (Forbidden, D39).
//  3. Check the permission in OpenFGA for the actor's user (Forbidden). A
//     system actor skips the check and is logged as itself.
//  4. With an idempotency key, return the first result of the same input, or
//     fail with IdempotencyConflict for different input (D32).
//  5. Open one transaction under a new command id (Db.withCommand). Reads run
//     READ ONLY and are not logged.
//  6. Run the body with the services its tags allow.
//  7. Write the command log row, then commit.
//  8. Send the outbox to OpenFGA and wait for it, so the caller sees its own
//     permission changes (D31).
//  A failure rolls back and writes a `failed` command log row in a separate
//  transaction, so attempts are audited too.
export class Dispatcher extends Context.Service<Dispatcher, {
  readonly catalog: ReadonlyMap<string, AnyCommand>
  // Typed entry, for code and tests that hold the command.
  readonly run: <Name extends string, Tags extends EffectTag, I, IE, A, AE, E>(
    command: Command<Name, Tags, I, IE, A, AE, E>,
    input: I,
    actor: Actor,
    options?: DispatchOptions,
  ) => Effect.Effect<A, E | DispatchError>
  // Untyped entry, for HTTP and MCP: the name and raw JSON input.
  readonly dispatch: (
    name: string,
    input: unknown,
    actor: Actor,
    options?: DispatchOptions,
  ) => Effect.Effect<unknown, unknown>
}>()("egre/commands/Dispatcher") {}

export { Forbidden }
