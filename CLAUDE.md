# Egre: guide for agents

Egre keeps the books of groups and events with double-entry accounting. Read [README.md](README.md) first, then [docs/decisions.md](docs/decisions.md). Every design choice has a numbered decision (D1, D2, ...), and this file refers to them.

**Status.** Design. No application code yet. The first release reconciles one past retreat (D49). The backend is an experiment with Effect 4 (D53).

## Rules for this repository

- **Decisions.** Never change a decision in place. Add a new decision that supersedes it, and mark the old one "Superseded by Dnn". A change of status is the only edit allowed.
- **Writing.** Docs use plain, short sentences. One idea per sentence, active voice, no jargon that a careful reader would have to look up.
- **The permission model.** After any change to the model ([fga.mod](fga.mod), [packages/authz/core.fga](packages/authz/core.fga) or a module's `.fga` file), run `pnpm test:authz` (`fga model test --tests fga.tests.yaml`). Every test must pass.
- **Ask first** before you add a dependency, change `tsconfig.json`, or change a decision.
- **The specification in `spec/`** (model, properties, scenarios, guards, golden files, regressions) may be added to. Do not remove or weaken anything there without a person's approval (D66). When a test fails, fix the code, not the test.

## Working style: follow pstack

Agents working on Egre follow [pstack](docs/agents/pstack/README.md). The files are vendored in `docs/agents/pstack/`. Read [poteto-mode.md](docs/agents/pstack/poteto-mode.md) once per session, and read a principle's file in full before you apply it. Decisions D68 to D71 encode the parts that matter most here.

- **Start.** Restate the goal and the smallest change that meets it, then proceed. Do not ask about work that can be undone (never block on the human). Stop only for a deploy, deleted data, a force-push to a shared branch, or a message to someone outside the run.
- **Before code.** Name the data shape first (foundational thinking, model the domain). For a change across a function boundary, sketch two shapes and pick the one where each piece of state has one owner ([architect](docs/agents/pstack/architect.md)). Shared shapes live in `packages/domain`.
- **While coding.** Make the smallest change (laziness protocol). Remove dead weight before adding (subtract before you add). Brand primitives and parse external data at the boundary, then trust the types inside (type system discipline, boundary discipline). Commands converge however often they run (make operations idempotent). When you replace an internal API, move every caller and delete the old one in the same change.
- **Tests.** A test checks what a caller can observe, with the expected value taken from the requirement, not from the code (test behaviour, not implementation; D62).
- **Done.** Prove it on the real thing: the real Postgres, the real OpenFGA, a started server (prove it works; D71). Work in small units that each end in a check (sequence verifiable units).
- **Shortcuts.** A temporary bridge, known gap or clean-up goes in [docs/tech-debt.md](docs/tech-debt.md) in the same commit that adds it, and its code comment names the item (`TDn`). Fixing it deletes the item in the same commit.
- **Lessons.** A mistake made twice becomes a check in the design, types, lint, CI or a test, not another line here (encode lessons in structure; D69).
- **Workers.** The first line of a worker's brief is `Read docs/agents/pstack/worker.md and CLAUDE.md before anything else.` A fix round goes to a fresh worker with the original brief and the earlier report. The lead reviews every diff (D70).
- **Unattended runs.** State the exit condition as a command, and keep `.audit/<run>.tsv` (D68; [autonomous run](docs/agents/pstack/playbooks/autonomous-run.md), [show me your work](docs/agents/pstack/show-me-your-work.md)).
- **Pull requests.** Title `type(scope): subject`. Body at most 40 lines, with `## Why`, `## What changed`, `## Scope`, `## Tradeoffs`, `## Blast Radius` and `## Verification`, empty ones dropped.

## Invariants that no change may break (D45)

1. The postings of every entry sum to zero. The app checks this, and so does a deferred trigger in Postgres (D61).
2. Entries never change. A correction is a reversal with a reason, plus a new entry (D3, D40).
3. Entry numbers in a ledger have no gaps (D3).
4. Every write is a command, run by `dispatch`, with an actor (D36, D38).
5. Every command checks permission in OpenFGA (D7).
6. The audit tables only grow. The app's database role has no `UPDATE` or `DELETE` on them (D41).
7. Agents may run `read` and `draft` commands only. A person posts (D39).
8. Money is an integer number of paise, never a float (D26).

## How the backend fits together

- **Egre is a core plus modules** (D75, D76). The core (`packages/`) owns spaces, people, roles, invites, commands, permissions and the audit trail, and knows nothing about money. Accounting (`modules/accounting`) is the first module: ledgers, entries, `Books` and the money commands, and AI import of PDFs and spreadsheets (`import.create`, `import.list`, `import.finish`, `draft.list`, `draft.edit`, `draft.accept`, `draft.discard`; [docs/bank-import.md](docs/bank-import.md)). A module exports one `EgreModule` (its commands, migrations, `.fga` file, roles, services, HTTP `api` and the `enable` command that sets it up in a space), never imports another module, and keeps its tables in its own Postgres schema. `spec/structure/dependencies.test.ts` checks the lanes. The split is recorded in [docs/plans/core-and-modules.md](docs/plans/core-and-modules.md).
- A **command** has a name, a doc string, an input schema, effect tags (`read`, `draft`, `post`, `admin`, `external`, `spend`) and a body (D36, D37).
- **`dispatch`** validates the input, checks permission, opens the transaction, runs the command, writes the command log and commits (D36). Each command says which space it acts in (`scopeOf`), and the log records it. HTTP routes and MCP tools both call it (D44). People routes are under `/v1/spaces/{spaceId}/...`; a module serves its own, such as accounting's `/v1/ledgers/{ledgerId}/...`.
- **Spaces turn modules on** (D76). A space lists its modules in `space_modules`. `space.create` turns on the app's default modules (accounting), so one call makes an event and its books; `module.enable` turns one on later. Each runs the module's `enable` command (accounting's `ledger.open`) through nested dispatch: the same transaction and actor, its own log row with a parent. A module's write commands are `Forbidden` in a space that has not turned it on.
- A command gets only the **services** its tags allow, and a module's commands also get the module's own services by tag. In accounting, only `post` commands get `Books` (D55).
- The **ledger core** (`modules/accounting/src/ledger`) is pure functions with no `Effect` (D59, D61): balance check, splitting, balances, projections and the Ledger export.
- **Roles depend on context** (D50). Never store a global role on a user.
- **Sign-in is Clerk's** (D79). `apps/api/src/Clerk.ts` is the only file that knows Clerk; the edge turns a Bearer session token into a `UserActor` and a personal token (`egre_...`) into an `AgentActor` (`apps/api/src/Auth.ts`). Egre keeps its own user ids, linked to Clerk users by verified email. Tests never need Clerk: they sign in through test mode (`SignIn.layerTest`, or `EGRE_TEST_AUTH=1` for a started server), which main refuses in production.

<!-- effect-solutions:start -->
## Effect Best Practices

**IMPORTANT:** Always consult effect-solutions before writing Effect code.

1. Run `effect-solutions list` to see available guides
2. Run `effect-solutions show <topic>...` for relevant patterns (supports multiple topics)
3. Search `~/.local/share/effect-solutions/effect` for real implementations

Topics: quick-start, project-setup, tsconfig, basics, services-and-layers, data-modeling, error-handling, config, testing, cli.

Never guess at Effect patterns - check the guide first.
<!-- effect-solutions:end -->

## Local Effect source

The Effect v4 repository is cloned to `~/.local/share/effect-solutions/effect` for reference. Its `main` branch is at `effect@4.2.1`, the version Egre uses. Use it to explore APIs, find usage examples and read type definitions when the guides are not enough:

- `LLMS.md`: Effect's own guide for agents.
- `ai-docs/src/`: runnable examples. The most relevant to Egre are `01_effect/` (basics, schema, services, errors, resources), `40_sql/`, `51_http-server/` (HttpApi and `HttpApiTest`), `06_schedule/`, `08_observability/`, `09_testing/` and `71_ai/` (the MCP server).
- `MIGRATION.md` and `migration/`: Effect 3 to Effect 4 changes.

If the clone is missing, which happens on a new machine:

```bash
git clone --depth 1 https://github.com/Effect-TS/effect.git ~/.local/share/effect-solutions/effect
```

Version 4 now lives in `Effect-TS/effect`. The older `effect-smol` repository is archived, so do not clone it.

## Effect: what to trust

Egre pins `effect@4.2.1`. Every `@effect/*` package uses the same exact version (D53). LLMs know Effect 3 better than Effect 4, and the Effect Solutions guides contain some names from Effect 4 pre-releases. **When a name in a guide or in your memory does not compile, the installed type definitions win.** Check them in `node_modules/effect/dist/*.d.ts` or in the local source.

These were checked against `effect@4.2.1` on 2026-12-07:

| Do not use | Use in Egre (4.2.1) |
|---|---|
| `Context.Tag`, `Effect.Tag`, `Effect.Service`, `ServiceMap.Service` | `Context.Service` (`import { Context } from "effect"`) |
| `Schema.TaggedErrorClass` (in the Effect Solutions guides) | `Schema.TaggedError` |
| `Schema.Defect` used as a value | `Schema.Defect()`: a function in 4.2.1 |
| `Config.redacted`, `Config.string`, `Config.int` | `Config.Redacted`, `Config.String`, `Config.Int`, `Config.Port`, or `Config.schema(schema, "NAME")` |
| `Schedule.both` | `Schedule.max([a, b])` (continues while every schedule continues), or `Effect.retry({ schedule, times })` |
| `Effect.catchAll`, `catchAllCause`, `catchAllDefect`, `catchSome` | `Effect.catch`, `catchCause`, `catchDefect`, `catchFilter` |
| `@effect/schema` | `effect/Schema` |
| `@effect/platform` HttpApi, `effect/unstable/http`, `effect/unstable/httpapi` | `effect/http`, `effect/http-api` |
| `effect/unstable/sql` | `effect/sql`, with `@effect/sql-pg` |
| Layers named `Default`, `Live` or `testLayer` | `layer`, and `layerTest` for tests (D55) |

The modules `effect/http-api`, `effect/sql`, `effect/ai` and `effect/observability` are marked `@stability unstable`: a minor release can break them. Keep code that uses them in the edge files: the HTTP edge, the database services, the MCP edge and the telemetry layer (D53).

## Effect practices, applied to Egre

### Basics (D58, D60)

- Write sequences with `Effect.gen` and `yield*`.
- Define every command and every service method that does I/O with `Effect.fn("name")`. That gives a trace span and call-site stack traces. Name commands after the command (`"entry.record"`), and service methods `"Books.post"`. Use `Effect.fnUntraced` for small internal helpers.
- Put cross-cutting behaviour, such as a timeout or a retry, in the second argument of `Effect.fn`. Do not wrap the body.
- For a call to another service, put a timeout on each attempt, retry with a named policy (D57), and put an overall timeout on all attempts.
- No `async`, `await`, `try`, `catch` or `Promise.all` in domain code. Wrap a promise library once, in its service, with `Effect.tryPromise` (D60).

### Services and layers (D55)

- A dependency is a `Context.Service` class with the id `"egre/<module>/<Name>"`, for example `"egre/authz/Authz"`.
- Service methods have no requirements (`R = never`). The layer gets the dependencies when it is built, and the methods close over them. A method's type then shows only its result and its errors.
- The primary layer is `static readonly layer`. A test layer is `static readonly layerTest`.
- Build the application layer once, in `main`, and provide it once. Do not scatter `Effect.provide` through the code.
- Layers are memoized by reference. Store a parameterized layer, such as the Postgres pool, in a module-level constant. If you call the constructor twice, you get two pools.
- Sketch leaf services first: the core's (`Authz`, `CommandLog`, `Outbox`, `Ids`) and a module's own (accounting's `Books`). Then write `dispatch` and the commands against them, and they type-check before any real layer exists.
- **Capabilities.** A command's effect tags limit the services it may require. A `read` command that does `yield* Books` must not compile (D37, D55).

### Errors (D54)

- Expected failures are `Schema.TaggedError` classes: `Unbalanced`, `PeriodClosed`, `StaleVersion`, `Forbidden`, `NotFound`, `IdempotencyConflict`, `InvalidInput` and the invite errors.
- Raise them with `return yield* new Unbalanced({ ... })`. The error is yieldable, so you do not need `Effect.fail`. The `return` tells TypeScript that execution stops.
- Recover with `Effect.catchTag` (which also takes an array of tags) or `Effect.catchTags`. `Effect.catch` is for the edges only.
- **Errors with reasons.** One error with a tagged `reason` field fits a family of related failures, such as an invite that is expired, revoked or already claimed. Recover from it with `Effect.catchReason` or `Effect.catchReasons`. `SqlError` uses the same pattern: `SerializationError` and `DeadlockError` are retried (D57), and `UniqueViolation` on an idempotency key becomes `IdempotencyConflict`.
- If no caller can act on a failure, such as an unexpected database error, turn it into a defect with `Effect.orDie`.
- To carry an unknown library error inside a typed error, add a field `cause: Schema.Defect()`.
- Catch defects only at the edge: log them, send them to Sentry, and return a 500.
- Every error tag maps to one HTTP status and one problem `type` (RFC 9457). The core's statuses are `coreErrors` in `@egre/commands/edge`, and each module lists its own errors' statuses in its `api`; a test checks the mapping. Where a status is chosen by matching on a tag, use `Match.value(...).pipe(Match.tag(...), Match.exhaustive)` so that a new error without a mapping does not compile.

### Data modeling (D59)

- **Brand nearly every primitive**, not only ids:
  - `Paise`, an integer;
  - `SpaceId`, `LedgerId`, `MemberId`, `EntryId`, `CommandId`, `UserId`;
  - `EntrySeq`, `AccountPath`, `Email`, `Slug`.

  A raw `number` must never be passed where `Paise` is expected.
- Records are `Schema.Class`. Variants are `Schema.TaggedClass` members of a `Schema.Union`, or `Schema.Literals` for plain strings. Examples are the entry kinds, the actor kinds (`user`, `agent`, `system`) and the invite kinds. Match on them with `Match.exhaustive`.
- Database tables use `Model.Class` from `effect/schema`. One declaration gives the variants for `select`, `insert`, `update` and JSON. To keep a column out of JSON, use `Model.FieldOnly(["select", "insert"])`, for example for an invite's `token_hash`.
- **Entries and postings are insert-only.** Never derive an update for them. Use a hand-written insert with `SqlSchema`, not `SqlModel.makeRepository`'s update. Tables that can change, such as members, invites and drafts, may use the repository.
- `@effect/sql-pg` returns Postgres `bigint` as a JS `bigint`. Decode it to `Paise` with `PaiseFromBigInt` from `@egre/db`, never with `Number(...)` by hand.
- Store command input in the command log with the command's own schema. `Schema.fromJsonString` handles JSON text.

### Config

- Each area has a config service with a `layer`: `DbConfig`, `FgaConfig`, `ClerkConfig`.
- Read values with `Config.schema(schema, "NAME")`, so that config gets the same brands and checks as the rest of the code.
- Secrets use `Config.Redacted`. Their values never appear in logs.
- Tests do not set environment variables. They provide the config service directly with `Layer.succeed(DbConfig, { ... })`.

### Testing (D62 to D66)

Read [docs/testing.md](docs/testing.md). In short:

- Test behaviour and invariants through `dispatch`, the HTTP API and the MCP server, against a real Postgres and a real OpenFGA. Unit tests are optional.
- **A new or changed command needs its model command** (generator, precondition, transition) and an entry in the coverage list (D64). A unit test does not replace it.
- Use `@effect/vitest`: `it.effect` for Effect code, and `it.effect.prop` with generators from the D59 schemas for properties over single values.
- Command sequences use fast-check's model-based testing (`fc.commands`, `fc.asyncModelRun`), called inside `it.effect` (D63).
- Start Postgres and OpenFGA once for a test file with `it.layer`. Give each test its own database, cloned from the template, and its own OpenFGA store.
- Use `TestClock` and the `Ids` test layer for fixed time and ids. Every random run prints its seed.
- Inject faults with test layers that wrap `Authz`, `Outbox` and `Db`.

### TypeScript and the Effect Language Service

These apply when the code is set up. They are not done yet.

- `tsconfig`:
  - `strict`, `exactOptionalPropertyTypes`, `noUnusedLocals` and `noImplicitOverride`;
  - `verbatimModuleSyntax` and `rewriteRelativeImportExtensions`;
  - `"module": "NodeNext"` for the API and the packages;
  - `incremental` and `composite` for the pnpm monorepo;
  - `skipLibCheck`, `sourceMap` and `declarationMap`.
- `"type": "module"` in each `package.json`.
- The `@effect/language-service` plugin in the root `tsconfig.json`, and `"prepare": "effect-language-service patch"` in the root `package.json`, so that `tsc` reports Effect diagnostics too.
- `"typecheck": "tsc --build --noEmit"` at the root.

## Template: a command

This compiles against `effect@4.2.1`. It shows the shape: branded types, a record, tagged errors, a service with a test layer, config, a traced command with a timeout, a retry policy, and exhaustive error matching.

```ts
import { Config, Context, Effect, Layer, Match, Redacted, Schedule, Schema } from "effect"

export const Paise = Schema.Int.pipe(Schema.brand("Paise"))
export type Paise = typeof Paise.Type
export const LedgerId = Schema.String.pipe(Schema.brand("LedgerId"))
export type LedgerId = typeof LedgerId.Type

export class Posting extends Schema.Class<Posting>("Posting")({
  account: Schema.String,
  amount: Paise,
}) {}

export class Unbalanced extends Schema.TaggedError<Unbalanced>()("Unbalanced", { sum: Schema.Int }) {}
export class Forbidden extends Schema.TaggedError<Forbidden>()("Forbidden", { action: Schema.String }) {}

export class Authz extends Context.Service<Authz, {
  readonly check: (action: string, ledger: LedgerId) => Effect.Effect<void, Forbidden>
}>()("egre/authz/Authz") {
  static readonly layerTest = Layer.succeed(Authz, { check: () => Effect.void })
}

export class DbConfig extends Context.Service<DbConfig, { readonly url: Redacted.Redacted }>()(
  "egre/db/DbConfig",
) {
  static readonly layer = Layer.effect(DbConfig, Effect.gen(function* () {
    return { url: yield* Config.Redacted("DATABASE_URL") }
  }))
}

// Pure ledger code returns plain values. Only the command turns them into effects.
const sumOf = (postings: ReadonlyArray<Posting>) => postings.reduce((s, p) => s + p.amount, 0)

export const recordEntry = Effect.fn("entry.record")(
  function* (ledger: LedgerId, postings: ReadonlyArray<Posting>) {
    const authz = yield* Authz
    yield* authz.check("can_record_money", ledger)
    const sum = sumOf(postings)
    if (sum !== 0) return yield* new Unbalanced({ sum })
    return postings.length
  },
  Effect.timeout("5 seconds"),
)

export const transientDb = Schedule.exponential("20 millis").pipe(Schedule.jittered)

export const problemStatus = (e: Unbalanced | Forbidden) =>
  Match.value(e).pipe(
    Match.tag("Unbalanced", () => 422),
    Match.tag("Forbidden", () => 403),
    Match.exhaustive,
  )
```

## Commands

Once the code exists:

```bash
pnpm typecheck
```

```bash
pnpm test
```

Now:

```bash
fga model test --tests fga.tests.yaml
```

The browser journeys, which build the web app first (they read a PDF and an Excel file with the test extractor):

```bash
pnpm test:e2e
```

The live test of the Gemini extractor runs only with `GEMINI_API_KEY` set, and costs a request:

```bash
pnpm vitest run spec/commands/extractor.live.test.ts
```
