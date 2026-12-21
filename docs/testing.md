# Testing

Egre tests what must be true, through the same entry points that people and agents use, against a real Postgres and a real OpenFGA. Inputs are generated, not hand-picked. Unit tests are optional (D62).

The decisions are D62 to D67 in [decisions.md](decisions.md). This document lists what each layer checks.

## The five layers

| Layer | What it checks | Runs against | Where |
|---|---|---|---|
| 1. Properties of the ledger core | The accounting maths, for every input | Pure functions, and `hledger` as a second implementation | `spec/accounting/ledger` |
| 2. Model-based tests | Random sequences of commands give the same results as the reference model, and every invariant holds after every step | `dispatch`, real Postgres, real OpenFGA | `spec/model` |
| 3. Scenarios | Real stories, from start to finish | The HTTP API through the typed client, and the MCP server through an MCP client | `spec/scenarios` |
| 4. Faults, concurrency and time | The same results when services fail, writers race and time passes | Layer 2 with fault-injecting test layers, parallel fibers and `TestClock` | `spec/faults` |
| 5. Database guards | Postgres refuses to break the invariants, even if the app tries | Raw SQL as the app's database role | `spec/guards` |

## 1. Properties of the ledger core

Inputs come from the schemas of D59, through `effect/Arbitrary` and `it.effect.prop`.

**Entries**
- Every entry built by the core balances: its postings sum to zero.
- An entry whose postings do not sum to zero is rejected with `Unbalanced`.
- A reversal has the same postings with opposite signs. An entry plus its reversal changes no balance.
- The canonical serialization of an entry (D3) decodes back to the same entry.

**Splitting** (largest remainder, D61)
- The shares sum exactly to the total.
- Each share differs from its exact value by less than one paisa.
- The result is the same on every run, and ties go by member order.
- Splitting by equal weights gives shares that differ by at most one paisa.
- A member with weight zero gets zero.

**Balances**
- The balance of each account equals the sum of its postings.
- The order in which entries are applied does not change any balance.
- The sum of all balances in a ledger is zero.

**Projections** (D6)
- A participant's view keeps the true balance of every account that is not a member account.
- In a participant's view, the other members are collapsed into `Assets:Members:others`, and that account's balance equals the sum of theirs.
- A participant's view never contains another member's name or postings.

**The Ledger export** (differential test)
- For a generated ledger: export it, run `hledger bal` and `ledger bal` on the file, and compare every balance with Egre's. They must be equal.
- `hledger check` passes on every export.
- A participant's export passes the same checks, and its non-member balances equal those of the full export.

## 2. Model-based tests

### The model

`spec/model` holds a pure, in-memory model of Egre: the core's spaces, members (claimed or not), roles per space, invites and history, the modules each space has turned on, and accounting's ledgers (one per space, opened when the space turns accounting on, by `space.create` or `module.enable` running `ledger.open` nested), entries, drafts, self-approval flags and shared statements. Each rule names its module and the space it acts in, read from the input or, for a command that makes the space, from the result. It uses the ledger core and nothing else. It is the executable specification (D63).

### Model commands

Each Egre command has a model command: a generator for its input, a precondition on the model state, and a transition with the expected result.

| Command | Precondition (examples) | Expected errors the model can produce |
|---|---|---|
| `space.create` | None | `InvalidInput` (a module the app does not have) |
| `module.enable` | The actor owns the space | `Forbidden`, `InvalidInput`, `NotFound`, `Conflict` (the module is on already) |
| `ledger.open` | The actor owns the space | `Forbidden` (accounting is off), `Conflict` (the space already has books) |
| `member.add` | The space exists | `Forbidden`, `Conflict` (the handle or the email is taken) |
| `member.update` | The member is in the space | `Forbidden`, `NotFound`, `Conflict` (the member has joined, or the email is taken) |
| `member.link` | A person signed in | `Unauthenticated`, `Forbidden` (not their verified email), `NotFound`, `Conflict` (theirs is another member) |
| `member.merge` | Both members exist in the same space | `Forbidden`, `NotFound` |
| `role.grant`, `role.revoke` | The actor is the owner | `Forbidden` |
| `role.set` | The member is in the space | `Forbidden`, `NotFound`, `Conflict` (the last owner steps down, or the member has not joined) |
| `invite.create`, `invite.revoke` | The member exists | `Forbidden`, `NotFound` |
| `invite.claim` | An invite was made earlier | The invite errors: expired, revoked, claimed |
| `entry.record` | The actor is an admin, and the space has a ledger | `Forbidden`, `Unbalanced`, `PeriodClosed` |
| `entry.reverse` | The entry exists and is not reversed | `Forbidden`, `NotFound`, `PeriodClosed` |
| `draft.create` | The actor is a person or an agent | `Forbidden` |
| `draft.approve`, `draft.reject` | The draft is pending | `Forbidden`, `StaleVersion` |
| `statement.share` | The actor is an admin | `Forbidden` |
| `space.close` | The actor is the owner | `Forbidden` |
| Reads: balances, history, a participant's view | None | `Forbidden`, `NotFound` |

The generator also chooses the actor of each command: a person in some role, an agent acting for a person, or a person with no role in the space. Many commands are meant to fail with `Forbidden`.

### Checks after every step

- The result, or the expected error, matches the model.
- The state matches the model: members, roles, entries, balances, drafts and statements.
- Every entry balances, and entry numbers in each ledger have no gaps.
- Each write produced exactly one command log row, with its actor, the user an agent acted for, and the roles held at the time (D38, D50).
- Each changed row in a mutable table has a matching row change linked to its command (D40).
- An entry that an admin posted or approved with their own posting carries the self-approval flag (D51).
- An agent never posted or ran an `admin` command (D39).
- **Permissions.** For a sample of actors, OpenFGA's answers for viewing and acting match the model's, on each space and on each ledger. That includes members who have not signed up yet (D47).

### Shrinking, seeds and coverage

- fast-check shrinks a failure to the shortest command sequence that still fails, and prints it with its seed.
- A failing seed is saved in `spec/regressions` and is replayed on every run from then on.
- A coverage check fails if the runs never reach a command, an expected error tag, or both answers (allowed and refused) of a permission check.

## 3. Scenarios

Scenarios are stories written as given / when / then. They use the typed `HttpApiClient` and Effect's MCP client against a running app. A story starts by creating a space (`spaces.create`), which opens its books in the same call; people, roles and invites go through the space's routes, and money through the ledger's. They are few, and a person should be able to read each one in a minute.

| Scenario | It shows that |
|---|---|
| **Reconcile the Coorg retreat** | 20 people, ticket payments, expenses that cover some of them, an admin who also attended, and a correction with a reason give the right final balances. The Ledger export matches the golden file and passes `hledger check` |
| **The organizer is also a participant** | Asha sees the books as an admin and her own statement as a participant. Her own reimbursement is flagged as self-approved |
| **A participant joins later** | Ravi's payments are recorded before he first signs in. He signs in and claims his invite. He then sees the summary, the expenses and his own history, and nobody else's contributions |
| **An edit after sharing** | A statement is shared. An admin reverses and replaces an entry with a reason. Participants see "changed since you saw it", and the history shows who changed what and why |
| **An agent does the data entry** | An agent signs in with a personal token, creates drafts through MCP, and cannot post them. An admin approves them, and the command log shows the agent acting for its person |
| **Roles in two events** | Asha is an admin in one event's space and a participant in another's. Each space and its ledger allow her exactly what her role there allows |
| **An invite cannot be reused** | An invite to a space with no books is claimed once. A second claim, a revoked invite and an expired invite each fail with their own error |
| **Closing the event** | After closing, new entries are refused with `PeriodClosed`, and the final statement is frozen |

**Golden files.** `spec/golden` holds the expected full export and the expected participant statements for the Coorg scenario. A golden file changes only when a person accepts the new output (D66).

**Browser tests.** When the organizer UI exists, a few Playwright tests cover the same stories through the browser. They are kept few, because the scenarios above already cover the behaviour.

## 4. Faults, concurrency and time

- **Faults.** The model tests run again with test layers that fail on purpose. The final state must equal the state of a run without faults.
  - OpenFGA unavailable for a while: permission tuples wait in the outbox and arrive later (D31).
  - Serialization conflicts and deadlocks: the transaction runs again (D57).
  - Timeouts on outside calls.
- **Concurrency.**
  - Many fibers post to one ledger at once: entry numbers have no gaps or repeats.
  - The same write sent twice with one idempotency key: it is posted once, and both calls return the same result.
  - Two admins approve the same draft at once: one succeeds, and the other gets `StaleVersion`.
  - Two people claim the same invite at once: one succeeds.
- **Time.** `TestClock` moves time forward, so invite expiry, retry schedules and closing dates are tested without waiting.

## 5. Database guards

Connected as the app's database role:
- `UPDATE` or `DELETE` on `entries`, `postings`, `command_log` or `row_changes` is refused (D41).
- Inserting an entry whose postings do not sum to zero fails at commit, through the deferred trigger (D61).
- Two entries with the same number in one ledger are refused by the unique constraint (D3).
- A change to a mutable table writes a row change, even when it is made with raw SQL (D40).

## Tools

| Need | Tool |
|---|---|
| Test runner | `@effect/vitest`: `it.effect`, `it.effect.prop`, `it.layer` |
| Values from schemas | `effect/Arbitrary`, over the D59 schemas |
| Model-based runs | fast-check: `fc.commands` and `fc.asyncModelRun`, called inside `it.effect` |
| Postgres and OpenFGA | Testcontainers: one container each for the whole run, started by `spec/globalSetup.ts`. Each test file joins them with `it.layer` |
| A clean database for each test | `CREATE DATABASE ... TEMPLATE egre_template`, from a database that is already migrated |
| A clean permission store for each test | A new OpenFGA store, with the model written to it |
| Fixed ids and time | The `Ids` test layer and `TestClock` |
| Readable failures | Spans to an in-memory exporter. A failure prints the trace of the failing command |
| The public edges | `HttpApiClient` for the API, and Effect's MCP client for the MCP server |
| Reference implementations | `hledger` and `ledger` |

## Running the tests

Once the code exists:

```bash
pnpm test
```

```bash
pnpm test:nightly
```

```bash
fga model test --tests fga.tests.yaml
```

| When | What runs |
|---|---|
| Every pull request | Properties, a few hundred model runs, every regression seed, the scenarios, the golden files, the database guards, `fga model test`, and the export checks with `ledger` and `hledger` |
| Nightly | Long model runs with new seeds, plus the fault and concurrency runs. A failing seed becomes a regression |

## Rules for agents

- When you add or change a command, add or change its model command and the coverage list (D64). Add a scenario if a story changes.
- You may add to `spec/`. Do not remove or weaken anything there without a person's approval: a property, a check, a scenario step, a golden file or a regression seed (D66).
- When a test fails, fix the code, not the test. If you think the test is wrong, say so and ask.

## Later: formal methods (D67)

1. **Quint** for the concurrent protocols: entry numbering across instances, the outbox, invite claim races and idempotency. Its traces are replayed through the model tests.
2. **Lean 4** for the accounting maths: exact splitting, reversals and projections.
3. **Alloy**, maybe, for permission properties across every visibility policy.
