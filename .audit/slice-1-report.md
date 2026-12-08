# Slice 1: morning report

**Branch:** `slice-1` on github.com/bhi5hmaraj/egre. It is pushed, there is no pull request, and `main` is untouched.

**Exit condition (D68):** `pnpm typecheck` and `pnpm test` pass, a Coorg scenario passes over HTTP against a started server, and the branch is pushed. **Met.**

| Check | Result |
|---|---|
| `pnpm typecheck` | clean |
| `pnpm test` | 62 files, 265 tests, about 45 s |
| `pnpm test:authz` | 15 tests, 94 checks |
| Model-based test, nightly (`EGRE_NIGHTLY=1`) | 500 runs, 17,267 steps, passed (seed 816750466) |
| Coorg export | `hledger check --strict` passes; balances match the hand-worked numbers |

The decision log is [slice-1.tsv](slice-1.tsv), one row per decision or checkpoint.

## What exists now

- **`packages/domain`:** shared shapes, including branded ids, `Handle`, real calendar dates, entry forms and `IdempotencyKey`. It also holds the tagged errors and the one retry module.
- **`packages/ledger`:** the pure ledger core.
  - Largest-remainder splits.
  - Builders for every entry kind, including settlement.
  - Validation in bigint.
  - Balances, settlement suggestions, the participant projection and the hledger/ledger export.
- **`packages/db`:** the Postgres schema, where the database itself enforces:
  - balanced entries at commit;
  - insert-only books;
  - gapless numbers assigned by the database;
  - reversals that must negate their target;
  - postings only with their entry;
  - audit metadata only from defaults;
  - every row naming a command logged in the same transaction;
  - agents never post.

  It also has the services and a harness that gives each test its own database.
- **`packages/authz`:** an OpenFGA service over plain HTTP. It writes the model at startup and converges tuples. One test container serves the run.
- **`packages/commands`:** the command contract, in which a read command that asks for the books does not compile. It also has:
  - `dispatch`;
  - the permission outbox with a drain that a bad row cannot block;
  - 14 commands;
  - redaction of secrets in the log.
- **`apps/api`:**
  - an HttpApi with OpenAPI;
  - Better Auth email-and-password sign-in, with a per-client rate limit;
  - personal tokens for MCP, where agents get only read and draft tools;
  - the real Dispatcher with a background outbox drain.
- **`spec/`:**
  - properties of the ledger core and domain;
  - database guards;
  - permission tests and a property test;
  - command tests;
  - edge tests, including one that starts the real process;
  - six scenarios over HTTP and MCP;
  - the reference model and the model-based test;
  - 32 regression tests from the reviews.

## How it was built

These ran as parallel workers in git worktrees: meld could not load as a plugin into a running session, so I ran the same pattern by hand.

1. **Wave 1:** the ledger core, the database and the permissions, each by its own worker.
2. **Foundation pass (pstack):** shared shapes moved to the domain package, type gaps were closed, and CI and test containers were set up.
3. **Review round 1:** two adversarial reviewers proved 11 problems. Fresh workers fixed them.
4. **Wave 2:** dispatch and the commands, then the edge and sign-in. Then the model-based tests and the scenarios.
5. **Review round 2:** two reviewers proved 15 more problems. Fresh workers fixed them.

Only problems a reviewer reproduced with a run were kept. Each one is now a test in `spec/regressions/`.

## Needs you

1. **Decisions to accept or change:**
   - D74: a space owns people; a ledger owns money.
   - D76: the module contract.
   - Also still open: D67 (formal methods, Proposed), and D30 (Better Auth), which is still marked Proposed though D52 relies on it.
2. **The golden Coorg export** is new: `spec/golden/coorg.journal`. Per D66, a person accepts it. Read it, and keep it as it is if it looks right.
3. **Spec changes to look at (D66).** None removes a check; each changes how a test sets up or what it expects, for the reason given.
   - `spec/guards/repositories.test.ts`: a fixture logged an agent posting, which the database now refuses, so it logs an agent drafting.
   - Three regression tests set up differently, because the fixes made their old setup impossible:
     - `spec/regressions/outbox-poison-row.test.ts`;
     - `spec/regressions/huge-amounts-break-balances.test.ts`;
     - `spec/regressions/failed-command-unlogged.test.ts`, which now expects `InvalidInput` and no log row, because invalid input is not logged (D36).
   - The history expectations in two tests now include `event.create` and `invite.claim`.
4. **Deploy:**
   - Railway is not set up.
   - When it is, set `TRUSTED_PROXY_HOPS=1`; otherwise everyone shares the proxy's sign-in limit.
   - Set `BETTER_AUTH_SECRET` to at least 32 characters.
   - Set `DATABASE_URL` (as `egre_app`) and `DATABASE_OWNER_URL`.
5. **CI** (`.github/workflows/ci.yml`) has never run. The download address for the fga CLI was guessed, because GitHub was blocked here.

## Known gaps

- Sign-up does not verify email, so binding an admin invite to an email only checks what the person typed.
- There are no participant views yet. Participants are refused the read routes (summary, expenses, own history).
- Drafts, shared statements and closing an event are not built. Neither are the scenarios that need them.
- The entry that corrects a reversed one does not link back to it in the export. The reversal's reason is not in the journal.
- Two owners revoking each other at the same instant can both pass the last-owner check.
- A refused outbox row of more than 100 tuples may have been applied in part.
- The lint rules from D60 are not added.
- The model-based test's shrinking is slow, because each attempt starts a fresh database and OpenFGA store.

## Decided tonight (in `docs/decisions.md`)

- **D68 to D71:** how agents build Egre, taken from pstack.
  - An unattended run has an exit condition and a decision log.
  - A lesson becomes structure, not more text.
  - The lead fixes the shapes.
  - Done means proven on the real system.

  pstack itself is vendored in `docs/agents/pstack/`, and `CLAUDE.md` follows it.
- **D72:** test containers start once per run.
- **D73:** superseded by D75.
- **D75:** Egre is a platform for coordination, and accounting is its first module.
- **D74 and D76:** proposed (see "Needs you").

The plan for the core and its modules is in `docs/plans/core-and-modules.md`. It waits for your go.

## To use meld next time

Install the plugin before the session starts:

```
claude plugin install meld --marketplace bhi5hmaraj/meld
```
