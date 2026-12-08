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
| TD14 | **No participant views.** Participants are refused the summary, expenses and own-history routes | The participant side of D16 is not usable | Build the read routes with their visibility checks |
| TD15 | Shared statements and closing an event are not built, nor the scenarios that need them. Drafts exist only from AI import: an agent cannot yet draft an entry of its own (`source = agent_draft`) | Not in the first release | Build when D49's retreat needs them; a `draft.create` command for agents over MCP |
| TD16 | **The export loses links.** The entry that corrects a reversed one does not link back to it, and the reversal's reason is not in the journal | An auditor reading only the journal misses why | Add the link and reason as journal comments; accept a new golden (D66) |
| TD32 | **A space cannot turn a module off** (D76). `space_modules` only grows, and no command removes a row | A group that stops using a module keeps it, and its commands, on | A `module.disable` command and a way to mark a row off without changing it, such as a second insert-only table of turn-offs |
| TD34 | **`GET /v1/spaces` asks OpenFGA once per role** (`ListObjects`, `packages/commands/src/reads.ts`). OpenFGA returns at most 1,000 objects per call and slows with many spaces | A person in more than 1,000 spaces sees only part of the list | Page the list, or keep an index of each user's spaces in Postgres, written with the outbox |
| TD29 | **A treasurer or auditor named on the ledger alone cannot list the space's members or read its history.** Those reads are now the space's (`can_view_members`, `can_view_history`: organizers, the org's finance people, and in a group its participants). Before, they followed the ledger's member detail, which treasurers and auditors have. No command names a treasurer or auditor alone yet, and an admin is an organizer | A sponsor given audit access sees the books but not the member list or the audit trail | Let modules add viewers to the space (`extend type space`, `define member_viewer: ... or auditor`), once a command grants these roles |
| TD37 | **The import worker is an in-process poller** (`modules/accounting/src/ImportWorker.ts`), one import at a time, oldest first. Two API replicas could both read the same pending import | A second Claude call for the same file (the second `import.finish` is a harmless `Conflict`); a long file delays the ones behind it | Claim imports with `FOR UPDATE SKIP LOCKED` and a lease column, or move to a job queue, before running more than one replica |
| TD38 | **No request body limit.** A JSON upload is read whole before `PdfContent` refuses more than 10 MB (a multipart upload is capped while it streams). Setting `MaxBodySize` instead turns an oversize body into a 500 | A very large JSON body uses memory before it is refused | A per-route limit that answers 413 |
| TD39 | **Uploaded PDFs stay in Postgres** (`accounting.imports.bytes`), unencrypted at the application level and with no retention period, and account or phone numbers are sent to Claude unmasked | Statements hold personal data longer than needed, and more of it leaves Egre than needed | Encrypt or move the bytes out of the row, delete them after the org's retention period, and mask numbers before extraction (bank-import.md, Access) |
| TD40 | **AI import is PDF and Claude only.** No CSV or spreadsheet files, no bank parsers, no balance check, no row fingerprints (only the whole file's SHA-256 is unique), no matching of existing entries, no rules, memory or Jev (D9, D14), no eval set | Overlapping statements, or a row already entered by hand, give duplicate drafts that a person must discard; an extraction error is caught only by the reviewer | Build the steps of bank-import.md's plan in order, starting with the balance check and row fingerprints |
| TD41 | **Draft suggestions are simple.** The payer is a whole-word match of the counterparty on a member's name or handle, else the uploader; the split is all members, equally; money in becomes a `payment` from a member; the categories are a fixed list | More editing per draft; money in from a sponsor cannot be accepted as a donation | Learn from accepted drafts (memory), and let a draft choose its entry kind |
| TD42 | **The history shows AI import commands by their raw names** (`import.create`, `draft.accept`): `describe` in `apps/web/ui/SpacePage.tsx` has no case for them, left alone so that the page's merge with the charts work stays one line | The history reads less well | Add the cases |

## 2. Testing and tooling

| # | What | Fix |
|---|---|---|
| TD17 | **CI has never run.** The download address for the fga CLI in `.github/workflows/ci.yml` was guessed | Run it once on GitHub and fix what breaks |
| TD18 | **The lint rules from D60 are not added** | Add them to the build and fix what they find |
| TD19 | **Model-based shrinking is slow:** each attempt starts a fresh database and OpenFGA store | Reuse one store per run with a fresh id prefix, or reset tables instead of databases |
| TD20 | **meld is emulated** with git worktrees and background workers | Install the real plugin before a session starts |

| TD35 | **The web app's API types are written by hand** (`apps/web/ui/api.ts`), not derived from `apps/api/src/Api.ts` | A route that changes shape breaks the app at run time, not at compile time; `pnpm test:e2e` catches the main journeys | Derive the JSON types from the catalog schemas (`Schema.Codec["Encoded"]`) in a browser-safe package, or use `HttpApiClient` if its bundle size is acceptable |
| TD36 | **`pnpm test:e2e` is not in CI.** It needs the web build and a Chromium that Playwright finds on the machine (`NODE_PATH`, `PLAYWRIGHT_BROWSERS_PATH`); Playwright is not a dependency of the repo | A change can break the web journeys without CI noticing | Add `playwright` as a dev dependency with its browser install step in CI, and run `pnpm test:e2e` there |

## 3. Needs a person

| # | What |
|---|---|
| TD24 | **Accept the golden Coorg export** `spec/golden/coorg.journal` (D66): read it, and keep it if it looks right |
| TD25 | **Look at the test changes** made during slice 1. None removes a check; each changes setup or an expectation, for a stated reason: `spec/guards/repositories.test.ts` (an agent now drafts instead of posting), `spec/regressions/outbox-poison-row.test.ts`, `huge-amounts-break-balances.test.ts`, `failed-command-unlogged.test.ts` (invalid input is not logged), and the history expectations that now include `event.create` and `invite.claim` |
| TD30 | **Look at the test changes of the core and modules split (S5 to S7).** Setups now open a space and then its ledger, so histories and outbox drains have one more row (`spec/commands/outbox.test.ts` drains 4, not 3). `member.list` and `command.history` are checked against the space's new relations. The model-based test generates `space.create` with a kind and `ledger.open` on its own. `spec/regressions/audit-attribution.test.ts` now inserts `space_id` (the ledger column is gone); the grants refuse the insert either way. At the edge, people routes declare only the core's errors, so a money error there is a 500 (`spec/edge/http.test.ts`) |
| TD31 | **Look at the test changes of "spaces turn modules on" (D76).** Setups make an event and its books in one `space.create`, so `createRetreat` and the scenarios no longer call `ledger.open`; the nested `ledger.open` still has its own log row, so histories keep it. The model-based test opens each run with `space.create` alone, generates `space.create` with `modules` and `module.enable`, and `ledger.open` run directly now fails with `Forbidden` (accounting off) or `Conflict` (on). Its row-change check covers the last command and the commands it ran nested, and log rows compare a `nested` flag. At the edge, the route lists and counts have the new `POST /v1/spaces/{spaceId}/modules` (`spec/edge/http.test.ts`, `spec/edge/main.test.ts`), and the route test's input indices moved by one |
| TD43 | **AI import added a dependency without asking:** `@anthropic-ai/sdk` 1.18.0 in `modules/accounting` (CLAUDE.md asks first; the worker rules said not to ask). Keep it, or say so |
| TD44 | **Look at the test changes of AI import.** No assertion was removed. Additions: the expected route lists and counts have the six import routes (`spec/edge/http.test.ts`, 17 to 23 operations in `spec/edge/main.test.ts`); the MCP tool lists have the six read and draft commands of AI import (`spec/scenarios/agent-data-entry.test.ts`, 6 to 12 tools in `spec/edge/main.test.ts`), including `import.finish`, so an agent for an organizer can finish a pending import itself; `fga.tests.yaml` gains `can_import_statement` true for an organizer and false for a participant. The scenario harness starts the app with `EGRE_TEST_EXTRACTOR=1`. The model-based test gains the seven commands and compares imports and drafts with the database; draft commands are weighted up so that each is both allowed and refused. They take a share of every sequence, so rare outcomes of the other commands (`entry.reverse` Conflict) take more batches to reach: `maxRuns` goes from 200 to 300 in `spec/model-based/model.test.ts`, and the test now needs about 100 to 200 sequences, 2 to 4 minutes. In 11 runs of 100 to 200 sequences, the model and the database never disagreed |
| TD26 | **Decisions still marked Proposed:** D15 to D18 (who sees what), D30 (Better Auth; D77 now settles the near term: keep it minimal, Clerk later), D33 (PDFs with Typst) and D67 (formal methods) |
