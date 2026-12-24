// Runs model commands against the real system (D63): each run gets a fresh
// database and OpenFGA store, and after every step the result and the state
// must agree with the model.
import { type CommandName, defaultModules, modules } from "@egre/api"
import { Dispatcher } from "@egre/commands"
import { commandsTestLayer, type commandsTestServers } from "@egre/commands/testing"
import { assert } from "@effect/vitest"
import { Cause, Clock, Context, Effect, Exit, Layer, Option } from "effect"
import { TestClock } from "effect/testing"
import fc from "fast-check"
import { advance, type Call, step, type Step } from "../model/model.ts"
import { emptyState, type State } from "../model/state.ts"
import { checkStep } from "./checks.ts"
import { clockStep, modelCommands } from "./commands.ts"
import { type ActorPick, actorPick } from "./generators.ts"
import { freshOf, observe } from "./observe.ts"

export type Servers = Layer.Success<typeof commandsTestServers>
// The core with every module, and the app's default modules (D76).
const testLayer = commandsTestLayer(modules, { defaultModules })
type Services = Servers | Layer.Success<typeof testLayer>

// The fast-check model: the reference state, replaced after each step.
export interface World {
  state: State
}
export interface Real {
  readonly exec: <A, E>(effect: Effect.Effect<A, E, Services>) => Promise<A>
}

// ---------------------------------------------------------------------------
// Coverage: which commands were allowed and refused, and which errors came up

const mustSee: { readonly [N in CommandName]: ReadonlyArray<string> } = {
  "space.create": ["Unauthenticated", "InvalidInput"],
  "module.enable": ["Conflict", "InvalidInput"],
  "ledger.open": ["Conflict"],
  "member.add": ["Conflict"],
  "member.update": ["Conflict", "NotFound"],
  "member.link": ["Forbidden", "Conflict", "NotFound", "Unauthenticated"],
  "member.list": [],
  "role.grant": [],
  "role.revoke": ["Conflict"],
  "role.set": ["Conflict (last owner)", "Conflict (not joined)", "NotFound"],
  "role.list": [],
  "entry.record": ["InvalidEntry"],
  "entry.reverse": ["Conflict", "NotFound"],
  "entry.list": [],
  "balances.get": [],
  "ledger.insights": [],
  "ledger.export": [],
  "invite.create": ["InvalidInput", "NotFound"],
  "invite.claim": [
    "Forbidden",
    "Conflict",
    "InviteUnusable:unknown",
    "InviteUnusable:revoked",
    "InviteUnusable:claimed",
    "InviteUnusable:expired",
  ],
  "invite.revoke": ["NotFound", "Conflict"],
  "command.history": [],
  "import.create": ["Conflict", "Unauthenticated"],
  "import.list": [],
  "import.finish": ["Conflict", "NotFound"],
  "draft.list": [],
  "draft.edit": ["StaleVersion", "Conflict", "NotFound"],
  "draft.accept": ["Conflict", "InvalidEntry"],
  "draft.discard": ["Conflict"],
}

export class Coverage {
  private readonly seen = new Map<string, Set<string>>()
  steps = 0
  note(name: CommandName, expected: Step) {
    this.steps += 1
    const seen = this.seen.get(name) ?? new Set()
    seen.add(expected.allowed ? "allowed" : "refused")
    if (expected.outcome._tag === "error") {
      const { error, reason } = expected.outcome
      seen.add(reason === undefined ? error : `${error}:${reason}`)
      if (expected.note !== undefined) seen.add(`${error} (${expected.note})`)
    }
    this.seen.set(name, seen)
  }
  // What no run reached: each command allowed and refused, and its errors.
  missing(): ReadonlyArray<string> {
    return (Object.keys(mustSee) as Array<CommandName>).flatMap((name) =>
      ["allowed", "refused", ...mustSee[name]]
        .filter((outcome) => !(this.seen.get(name)?.has(outcome) ?? false))
        .map((outcome) => `${name} ${outcome}`)
    )
  }
}

// ---------------------------------------------------------------------------
// Steps

const short = (text: string) => text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-([0-9a-f]{12})/g, "…$1")

const describeCall = (call: Call) => {
  const actor = call.actor._tag === "user"
    ? call.actor.userId
    : call.actor._tag === "agent"
    ? `agent for ${call.actor.onBehalfOf}`
    : "system"
  return short(`${call.name} by ${actor} ${JSON.stringify(call.input)}`)
}

const outcomeOf = (exit: Exit.Exit<unknown, unknown>, call: Call) => {
  if (Exit.isSuccess(exit)) return { _tag: "ok", value: observe(call.name, exit.value) }
  const failure = Cause.findErrorOption(exit.cause)
  if (Option.isNone(failure)) throw new Error(`${describeCall(call)} died: ${String(Cause.squash(exit.cause))}`)
  const error = failure.value as { readonly _tag: string; readonly reason?: string }
  return error.reason === undefined
    ? { _tag: "error", error: error._tag }
    : { _tag: "error", error: error._tag, reason: error.reason }
}

const runCall = async (world: World, real: Real, call: Call, coverage: Coverage) => {
  const exit = await real.exec(
    Effect.exit(Effect.flatMap(Dispatcher, (d) => d.dispatch(call.name, call.input, call.actor))),
  )
  const fresh = Exit.isSuccess(exit) ? freshOf(call.name, exit.value) : {}
  const expected = step(world.state, call, fresh)
  assert.deepStrictEqual(outcomeOf(exit, call), expected.outcome, `the outcome of ${describeCall(call)}`)
  await real.exec(checkStep(coverage.steps, call, expected))
  world.state = expected.state
  coverage.note(call.name, expected)
}

class CommandStep implements fc.AsyncCommand<World, Real> {
  private ran = ""
  constructor(
    readonly name: CommandName,
    readonly input: unknown,
    readonly actor: ActorPick,
    readonly coverage: Coverage,
  ) {}
  check(world: Readonly<World>) {
    return modelCommands[this.name].ready(world.state)
  }
  async run(world: World, real: Real) {
    const command = modelCommands[this.name] as { resolve: (s: State, input: unknown, actor: ActorPick) => Call }
    const call = command.resolve(world.state, this.input, this.actor)
    this.ran = describeCall(call)
    await runCall(world, real, call, this.coverage)
  }
  toString() {
    return this.ran === "" ? `${this.name} ${JSON.stringify(this.input)} ${JSON.stringify(this.actor)}` : this.ran
  }
}

class ClockStep implements fc.AsyncCommand<World, Real> {
  constructor(readonly days: number) {}
  check(world: Readonly<World>) {
    return clockStep.ready(world.state)
  }
  async run(world: World, real: Real) {
    await real.exec(TestClock.adjust(`${this.days} days`))
    world.state = advance(world.state, this.days * 24 * 60 * 60 * 1000)
  }
  toString() {
    return `${this.days} days pass`
  }
}

export const steps = (coverage: Coverage): fc.Arbitrary<fc.AsyncCommand<World, Real>> =>
  fc.oneof(
    ...(Object.keys(modelCommands) as Array<CommandName>).map((name) => ({
      weight: modelCommands[name].weight,
      arbitrary: fc.tuple(modelCommands[name].input as fc.Arbitrary<unknown>, actorPick).map(
        ([input, actor]): fc.AsyncCommand<World, Real> => new CommandStep(name, input, actor, coverage),
      ),
    })),
    { weight: clockStep.weight, arbitrary: clockStep.input.map((days) => new ClockStep(days)) },
  )

// ---------------------------------------------------------------------------
// Runs

export interface RunOptions {
  readonly maxCommands: number
  readonly replayPath?: string
}

// One sequence, on a fresh database and OpenFGA store.
const runSequence = (servers: Context.Context<Servers>, commands: Iterable<fc.AsyncCommand<World, Real>>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const services = Context.merge(servers, yield* Layer.build(testLayer))
      const now = yield* Clock.currentTimeMillis
      const real: Real = { exec: (effect) => Effect.runPromiseWith(services)(effect) }
      yield* Effect.promise(() => fc.asyncModelRun(() => ({ model: { state: emptyState(now) }, real }), commands))
    }),
  )

// Every run opens with two spaces, each with the app's default modules, so
// its books open in the same call (D76), so that most commands have a space
// and a ledger to act on and some act across them.
const opening = (coverage: Coverage) =>
  fc.tuple(modelCommands["space.create"].input, fc.nat(99)).map(([input, who]) => [
    new CommandStep("space.create", { ...input, modules: undefined }, { kind: "manager", n: who }, coverage),
  ])

// The property: every generated sequence agrees with the model.
export const modelProperty = (servers: Context.Context<Servers>, coverage: Coverage, options: RunOptions) =>
  fc.asyncProperty(
    opening(coverage),
    opening(coverage),
    // Without fast-check's bias towards small values in early runs, so that
    // every run is as long and as varied as the later ones.
    fc.noBias(fc.commands([steps(coverage)], {
      maxCommands: options.maxCommands,
      size: "max",
      ...(options.replayPath === undefined ? {} : { replayPath: options.replayPath }),
    })),
    (first, second, commands) =>
      Effect.runPromiseWith(servers)(runSequence(servers, [...first, ...second, ...commands])),
  )
