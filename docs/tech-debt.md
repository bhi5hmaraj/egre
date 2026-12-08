# Tech debt

This is the list of shortcuts, known gaps and clean-ups that Egre owes. Each item says what is wrong, why it is there and what removes it.

Rules:

- Fix an item and delete it **in the same commit**. Log the fix in `.audit/`.
- A new shortcut gets a line here, in the same commit that adds it. A shortcut not listed here is a bug.
- In code, a bridge carries a comment naming its item, such as `// TDn`. Searching for the item finds every caller.
- Items marked **Needs a person** cannot be closed by an agent (D66).

Last reviewed: 2026-12-08, during the core and modules split ([plans/core-and-modules.md](plans/core-and-modules.md)).

## 1. Code in the wrong place

The core must know nothing about money (D75, D76).

| # | What | Move to | When |
|---|---|---|---|
| TD8 | **The API hand-writes the money routes** (`EntriesGroup`, `LedgersGroup`) and maps money errors by importing them in `apps/api/src/errors.ts`. `EgreModule` has no `api` yet | Each module exports its own HttpApi group and error mapping (`ModuleApi`, D76) | S6 |

## 2. Known gaps in behaviour

Real problems, known and accepted for now.

| # | Gap | Risk | Fix |
|---|---|---|---|
| TD11 | **Sign-up does not verify email.** Binding an admin invite to an email only checks what the person typed | Someone who signs up with another person's email can claim that person's admin invite | Turn on email verification in Better Auth before any real invite is sent |
| TD12 | **Two owners revoking each other at the same instant can both pass the last-owner check** | A space with no owner | Lock the space's owner rows (`SELECT … FOR UPDATE`) in the check, or a deferred database check |
| TD13 | **A refused outbox row with more than 100 tuples may have been applied in part** | Permissions out of step with the database | Split rows to at most 100 tuples when written, or reconcile a failed row |
| TD14 | **No participant views.** Participants are refused the summary, expenses and own-history routes | The participant side of D16 is not usable | Build the read routes with their visibility checks |
| TD15 | Drafts, shared statements and closing an event are not built, nor the scenarios that need them | Not in the first release | Build when D49's retreat needs them |
| TD16 | **The export loses links.** The entry that corrects a reversed one does not link back to it, and the reversal's reason is not in the journal | An auditor reading only the journal misses why | Add the link and reason as journal comments; accept a new golden (D66) |
| TD28 | **Accounting is not on by default, and a space does not list its modules** (D74, D76). `space.create` makes only the space; the owner opens its books with `ledger.open`. A money command in a space with no ledger fails with `Forbidden`, as D76 asks, but because the ledger does not exist, not because a module list says so | A client must make two calls to start an event with books. Nothing records that a space turned a module off | A `space_modules` table written by `space.create` and by a `module.enable` command that runs the module's opening command through nested dispatch (D76) |
| TD29 | **A treasurer or auditor named on the ledger alone cannot list the space's members or read its history.** Those reads are now the space's (`can_view_members`, `can_view_history`: organizers, the org's finance people, and in a group its participants). Before, they followed the ledger's member detail, which treasurers and auditors have. No command names a treasurer or auditor alone yet, and an admin is an organizer | A sponsor given audit access sees the books but not the member list or the audit trail | Let modules add viewers to the space (`extend type space`, `define member_viewer: ... or auditor`), once a command grants these roles |

## 3. Testing and tooling

| # | What | Fix |
|---|---|---|
| TD17 | **CI has never run.** The download address for the fga CLI in `.github/workflows/ci.yml` was guessed | Run it once on GitHub and fix what breaks |
| TD18 | **The lint rules from D60 are not added** | Add them to the build and fix what they find |
| TD19 | **Model-based shrinking is slow:** each attempt starts a fresh database and OpenFGA store | Reuse one store per run with a fresh id prefix, or reset tables instead of databases |
| TD20 | **meld is emulated** with git worktrees and background workers | Install the real plugin before a session starts |

## 4. Docs that drift

| # | What | Fix |
|---|---|---|
| TD21 | CLAUDE.md still mentions `packages/ledger` and names `Books` as core | S7 |
| TD22 | `docs/spec.md`, `docs/accounting.md` and `docs/testing.md` describe ledgers as owning people | S7: rewrite around spaces (D74) |
| TD23 | `docs/decisions.md` links to `authz/model.fga`, which no longer exists. Decisions are not edited in place | Add a note at the top of the file that the model now lives in `fga.mod` |

## 5. Needs a person

| # | What |
|---|---|
| TD24 | **Accept the golden Coorg export** `spec/golden/coorg.journal` (D66): read it, and keep it if it looks right |
| TD25 | **Look at the test changes** made during slice 1. None removes a check; each changes setup or an expectation, for a stated reason: `spec/guards/repositories.test.ts` (an agent now drafts instead of posting), `spec/regressions/outbox-poison-row.test.ts`, `huge-amounts-break-balances.test.ts`, `failed-command-unlogged.test.ts` (invalid input is not logged), and the history expectations that now include `event.create` and `invite.claim` |
| TD30 | **Look at the test changes of the core and modules split (S5 to S7).** Setups now open a space and then its ledger, so histories and outbox drains have one more row (`spec/commands/outbox.test.ts` drains 4, not 3). `member.list` and `command.history` are checked against the space's new relations. The model-based test generates `space.create` with a kind and `ledger.open` on its own |
| TD26 | **Decisions still marked Proposed:** D15 to D18 (who sees what), D30 (Better Auth, which D52 already relies on), D33 (PDFs with Typst) and D67 (formal methods) |
| TD27 | **Deploy is not set up.** On Railway, set `TRUSTED_PROXY_HOPS=1` (otherwise everyone shares the proxy's sign-in limit), `BETTER_AUTH_SECRET` (at least 32 characters), `DATABASE_URL` (as `egre_app`) and `DATABASE_OWNER_URL` |
