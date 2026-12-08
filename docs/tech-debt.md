# Tech debt

This is the list of shortcuts, known gaps and clean-ups that Egre owes. Each item says what is wrong, why it is there and what removes it.

Rules:

- Fix an item and delete it **in the same commit**. Log the fix in `.audit/`.
- A new shortcut gets a line here, in the same commit that adds it. A shortcut not listed here is a bug.
- In code, a bridge carries a comment naming its item, such as `// TDn`. Searching for the item finds every caller.
- Items marked **Needs a person** cannot be closed by an agent (D66).

Last reviewed: 2026-12-08, during the core and modules split ([plans/core-and-modules.md](plans/core-and-modules.md)).

## 1. Known gaps in behaviour

Real problems, known and accepted for now.

| # | Gap | Risk | Fix |
|---|---|---|---|
| TD11 | **Sign-up does not verify email.** Binding an admin invite to an email only checks what the person typed | Someone who signs up with another person's email can claim that person's admin invite | Moving to Clerk (D77), which verifies email. Until then, send no real invite to an outside email |
| TD12 | **Two owners revoking each other at the same instant can both pass the last-owner check** | A space with no owner | Lock the space's owner rows (`SELECT … FOR UPDATE`) in the check, or a deferred database check |
| TD13 | **A refused outbox row with more than 100 tuples may have been applied in part** | Permissions out of step with the database | Split rows to at most 100 tuples when written, or reconcile a failed row |
| TD14 | **No participant views.** Participants are refused the summary, expenses and own-history routes. `GET /v1/ledgers/{ledgerId}/insights` (`ledger.insights`) is refused to them too: it needs member detail, as `balances.get` does, because it lists each member's paid, share and net | The participant side of D16 is not usable; an event's participants see no charts | Build the read routes with their visibility checks. For insights: give summary viewers the totals, sources, categories and days without `members`, merging any breakdown over fewer than 3 people (D17) |
| TD15 | Drafts, shared statements and closing an event are not built, nor the scenarios that need them | Not in the first release | Build when D49's retreat needs them |
| TD16 | **The export loses links.** The entry that corrects a reversed one does not link back to it, and the reversal's reason is not in the journal | An auditor reading only the journal misses why | Add the link and reason as journal comments; accept a new golden (D66) |
| TD32 | **A space cannot turn a module off** (D76). `space_modules` only grows, and no command removes a row | A group that stops using a module keeps it, and its commands, on | A `module.disable` command and a way to mark a row off without changing it, such as a second insert-only table of turn-offs |
| TD34 | **`GET /v1/spaces` asks OpenFGA once per role** (`ListObjects`, `packages/commands/src/reads.ts`). OpenFGA returns at most 1,000 objects per call and slows with many spaces | A person in more than 1,000 spaces sees only part of the list | Page the list, or keep an index of each user's spaces in Postgres, written with the outbox |
| TD29 | **A treasurer or auditor named on the ledger alone cannot list the space's members or read its history.** Those reads are now the space's (`can_view_members`, `can_view_history`: organizers, the org's finance people, and in a group its participants). Before, they followed the ledger's member detail, which treasurers and auditors have. No command names a treasurer or auditor alone yet, and an admin is an organizer | A sponsor given audit access sees the books but not the member list or the audit trail | Let modules add viewers to the space (`extend type space`, `define member_viewer: ... or auditor`), once a command grants these roles |

## 2. Testing and tooling

| # | What | Fix |
|---|---|---|
| TD17 | **CI has never run.** The download address for the fga CLI in `.github/workflows/ci.yml` was guessed | Run it once on GitHub and fix what breaks |
| TD18 | **The lint rules from D60 are not added** | Add them to the build and fix what they find |
| TD19 | **Model-based shrinking is slow:** each attempt starts a fresh database and OpenFGA store | Reuse one store per run with a fresh id prefix, or reset tables instead of databases |
| TD20 | **meld is emulated** with git worktrees and background workers | Install the real plugin before a session starts |

| TD35 | **The web app's API types are written by hand** (`apps/web/ui/api.ts`), not derived from `apps/api/src/Api.ts` | A route that changes shape breaks the app at run time, not at compile time; `pnpm test:e2e` catches the main journeys | Derive the JSON types from the catalog schemas (`Schema.Codec["Encoded"]`) in a browser-safe package, or use `HttpApiClient` if its bundle size is acceptable |
| TD37 | **The web app has no dark theme.** The Insights charts carry dark steps of their colours, validated on a dark surface, but they apply only under `data-theme="dark"`, which nothing sets (`apps/web/ui/style.css`) | A person whose phone is in dark mode sees the light app, charts included | Add a dark theme to the whole app (surfaces, text, inputs), set by `prefers-color-scheme` and a toggle, and scope the chart tokens to it |
| TD36 | **`pnpm test:e2e` is not in CI.** It needs the web build and a Chromium that Playwright finds on the machine (`NODE_PATH`, `PLAYWRIGHT_BROWSERS_PATH`); Playwright is not a dependency of the repo | A change can break the web journeys without CI noticing | Add `playwright` as a dev dependency with its browser install step in CI, and run `pnpm test:e2e` there |

## 3. Needs a person

| # | What |
|---|---|
| TD24 | **Accept the golden Coorg export** `spec/golden/coorg.journal` (D66): read it, and keep it if it looks right |
| TD25 | **Look at the test changes** made during slice 1. None removes a check; each changes setup or an expectation, for a stated reason: `spec/guards/repositories.test.ts` (an agent now drafts instead of posting), `spec/regressions/outbox-poison-row.test.ts`, `huge-amounts-break-balances.test.ts`, `failed-command-unlogged.test.ts` (invalid input is not logged), and the history expectations that now include `event.create` and `invite.claim` |
| TD30 | **Look at the test changes of the core and modules split (S5 to S7).** Setups now open a space and then its ledger, so histories and outbox drains have one more row (`spec/commands/outbox.test.ts` drains 4, not 3). `member.list` and `command.history` are checked against the space's new relations. The model-based test generates `space.create` with a kind and `ledger.open` on its own. `spec/regressions/audit-attribution.test.ts` now inserts `space_id` (the ledger column is gone); the grants refuse the insert either way. At the edge, people routes declare only the core's errors, so a money error there is a 500 (`spec/edge/http.test.ts`) |
| TD31 | **Look at the test changes of "spaces turn modules on" (D76).** Setups make an event and its books in one `space.create`, so `createRetreat` and the scenarios no longer call `ledger.open`; the nested `ledger.open` still has its own log row, so histories keep it. The model-based test opens each run with `space.create` alone, generates `space.create` with `modules` and `module.enable`, and `ledger.open` run directly now fails with `Forbidden` (accounting off) or `Conflict` (on). Its row-change check covers the last command and the commands it ran nested, and log rows compare a `nested` flag. At the edge, the route lists and counts have the new `POST /v1/spaces/{spaceId}/modules` (`spec/edge/http.test.ts`, `spec/edge/main.test.ts`), and the route test's input indices moved by one |
| TD26 | **Decisions still marked Proposed:** D15 to D18 (who sees what), D30 (Better Auth; D77 now settles the near term: keep it minimal, Clerk later), D33 (PDFs with Typst) and D67 (formal methods) |
