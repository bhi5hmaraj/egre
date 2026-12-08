# Plan: the core and the accounting module (D74, D75, D76)

**What changes.** Egre becomes a core for coordination plus modules. Accounting, which is all of today's money code, becomes the first module. A **space** (an event or a group) in the core owns members, the people roles and invites. A **ledger** in the accounting module belongs to one space and owns the books. Behaviour seen through the API stays the same, apart from ids and routes.

**When.** After the model-based tests and the scenarios are merged on `slice-1`, and after a person accepts D74 and D76. Nothing has shipped, so schema changes rewrite the migrations in place.

**How it is run.** The steps are coupled, so one owner does them in order, with one commit per step, each green before the next (D70; pstack: sequence verifiable units). S3 and S4 touch different files and may go to two workers, merged before S5. Tests are moved, not weakened (D66): a moved test keeps every assertion.

## Target layout

| Path | Holds |
|---|---|
| `packages/domain` | Core shapes: ids, spaces, members, invites, actors, effect tags, errors, retry policies |
| `packages/db` | Core tables (`spaces`, `members`, `invites`, `command_log`, `row_changes`, `authz_outbox`), the audit trigger and command check as reusable SQL functions, migrations for several directories |
| `packages/authz` | `core.fga`, `fga.mod`, the Authz service and the tuple builders for core types |
| `packages/commands` | The kernel: the contract, `EgreModule`, catalog composition, `dispatch` and the outbox. Core commands: space, member, role, invite, history |
| `modules/accounting` | The pure ledger core (today `packages/ledger`), the `Books` service, `accounting.fga`, migrations in schema `accounting`, the money commands, the routes, and its model commands and guards |
| `apps/api` | Composes the core with `[accounting]`: one catalog, one HttpApi, one MCP server |

## Steps in landing order

| Step | Change | Depends on |
|---|---|---|
| S1 | The module contract and the dependency check | none |
| S2 | Move the money code to `modules/accounting` | S1 |
| S3 | Modular permission model with `space` | S2 |
| S4 | Core and module schemas, with `spaces` | S2 |
| S5 | Catalog composition and the core commands on spaces | S3, S4 |
| S6 | The edge from the composed catalog | S5 |
| S7 | Model, scenarios and docs | S5, S6 |

## S1. The module contract and the dependency check

- [ ] Depends on: nothing.
- [ ] Files:
  - `packages/commands/src/module.ts` (new);
  - `spec/structure/dependencies.test.ts` (new);
  - `pnpm-workspace.yaml` (add `modules/*`);
  - `tsconfig.json`, `vitest.config.ts` (include `modules/`).
- [ ] Change: write the `EgreModule` interface from D76 and `composeCatalog(core, modules)`, which fails on a duplicate command name. Write the dependency test: the core never depends on a module, and a module never depends on another module.
- [ ] Result: the contract compiles, and the test passes with no modules yet.
- [ ] Verify:
  - `pnpm typecheck` passes.
  - The dependency test fails when a fake core dependency on a module is added, and passes again when it is removed.

## S2. Move the money code to modules/accounting

- [ ] Depends on: S1.
- [ ] Files:
  - `packages/ledger` → `modules/accounting/src/ledger`;
  - `Books` from `packages/db`;
  - the money shapes from `packages/domain` (`Posting`, `NewEntry`, `Entry`, `EntryKind`, `EntryForm` and its cases, `Paise`, `AccountPath`);
  - the money commands (`entry.*`, `balances.get`, `ledger.export`) from `packages/commands`;
  - `spec/properties/ledger` → `modules/accounting/spec` or `spec/accounting`.
- [ ] Change: move the code with its callers in one change (pstack: migrate callers then delete legacy APIs). `modules/accounting` exports an `EgreModule`.
- [ ] Result: the same tests pass, and nothing outside `modules/accounting` mentions postings or entries.
- [ ] Verify:
  - `pnpm test` passes with the same number of tests.
  - `grep -rn "Posting\|EntryForm" packages apps` finds nothing.

## S3. Modular permission model with space

- [ ] Depends on: S2.
- [ ] Files:
  - `authz/model.fga` → `packages/authz/core.fga` and `modules/accounting/accounting.fga`;
  - `fga.mod`;
  - `authz/model.fga.yaml`;
  - `packages/authz/src/*`;
  - `spec/authz/*`.
- [ ] Change:
  - The core has `user`, `org`, `space` and `member`. Its roles are owner, organizer and participant on the space, and `can_manage_members`.
  - The accounting file has `type ledger`, with `define space: [space]`, the inherited people roles, treasurer, auditor, visibility and the money actions. It also has `extend type space` for anything a space needs from accounting.
  - The model loader reads `fga.mod` with `transformModularDSLToJSONObject`.
- [ ] Result: the same people may do the same things as before.
- [ ] Verify:
  - `fga model test --tests authz/model.fga.yaml` passes, using `model_file: fga.mod`.
  - `pnpm vitest run spec/authz spec/regressions` passes.

## S4. Core and module schemas, with spaces

- [ ] Depends on: S2.
- [ ] Files:
  - `packages/db/migrations/*`;
  - `modules/accounting/migrations/*`;
  - `packages/db/src/*`;
  - `spec/guards/*`.
- [ ] Change:
  - The core migrations create `spaces` and move members and invites to `space_id`. They define `egre_row_change`, `egre_check_command` and the insert-only grants as functions a module can attach.
  - The accounting migrations create `accounting.ledgers` (with `space_id`), `entries`, `postings`, `drafts` and `snapshots`, and attach the core functions.
  - The posting trigger checks that the member's space is the ledger's space.
  - The migrator runs the core's directory, then each module's.
  - `command_log` gains `module`.
- [ ] Result: every guard still holds.
- [ ] Verify:
  - `pnpm vitest run spec/guards spec/regressions` passes.
  - New guards:
    - a member of another space on a posting is refused;
    - the audit trigger and command check cover `spaces` and the accounting tables.

## S5. Catalog composition and the core commands on spaces

- [ ] Depends on: S3 and S4.
- [ ] Files: `packages/commands/src/*`, `modules/accounting/src/commands/*`, `spec/commands/*`.
- [ ] Change:
  - `space.create` replaces `event.create` and turns on the space's default modules. Accounting creates the space's ledger when it is turned on.
  - `member.*`, `invite.*` and `role.*` take `spaceId`. A command of a module that is off in the space fails with `Forbidden`.
  - `ledgerOf` becomes `scopeOf` (space or ledger) for the command log.
  - Delete the S4 bridge, listed below.
- [ ] The S4 bridge. S4 moved members and invites to spaces but kept the commands' inputs and outputs. These pieces hold the two together, and S5 deletes each one:
  - `packages/commands/src/bridge.ts`: the `LedgerSpaces` service and the `EventLedger` record, and their export from `index.ts`.
  - `LedgerSpaces` in `Base` (`contract.ts`) and in `BodyServices`, and `spaceOfLedger` (`dispatch.ts`). The command log's `space_id` then comes from `scopeOf`.
  - `ledgerSpacesLayer` in `modules/accounting/src/Ledgers.ts`, and `LedgerSpaces` in `accountingModule`'s layer and type.
  - The `spaceOf`, `ledgerOf` and `open` calls in `event.create`, `member.add`, `member.list`, `invite.create`, `invite.claim` and `invite.revoke`.
  - `command_log.ledger_id`, `CommandLogRecord.ledgerId` and `CommandLog.listForLedger`, once `scopeOf` names the scope.
  - The `LedgerSpaces` lookup in the read-only test of `spec/commands/dispatch.test.ts`.
  - For S6 and S7: `spaceId` beside `ledgerId` in the fake dispatcher's state, `Member.ledgerId` in the model, and the join from invites to `accounting.ledgers` in `spec/model-based/checks.ts`.
- [ ] Result: the commands work as before. The catalog is the core's commands plus accounting's.
- [ ] Verify:
  - `pnpm vitest run spec/commands` passes, and so does the catalog structural test.
  - A new test: a second module with a clashing name fails to compose.

## S6. The edge from the composed catalog

- [ ] Depends on: S5.
- [ ] Files: `apps/api/src/*`, `spec/edge/*`.
- [ ] Change:
  - The HttpApi is the core group plus each module's group. People routes move under `/v1/spaces/{spaceId}/...`, and money routes stay under `/v1/ledgers/{ledgerId}/...`.
  - The MCP tools come from the composed catalog.
- [ ] Result: `/openapi.json` shows every module's routes.
- [ ] Verify:
  - `pnpm vitest run spec/edge` passes.
  - `spec/edge/main.test.ts` drives the real process.

## S7. Model, scenarios and docs

- [ ] Depends on: S5 and S6.
- [ ] Files:
  - `spec/model/*`, the model-based test, `spec/scenarios/*`;
  - `docs/accounting.md`, `docs/authz.md`, `docs/testing.md`, `CLAUDE.md`, `README.md`.
- [ ] Change: the reference model is the core model plus accounting's model commands. The scenarios use space routes for people.
- [ ] Result: the Coorg golden export is unchanged, because the books did not change.
- [ ] Verify:
  - `pnpm test` passes, and so does one `EGRE_NIGHTLY=1` run.
  - `git diff spec/golden` is empty.

## Done means

- `pnpm typecheck`, `pnpm test` and `pnpm test:authz` pass.
- The Coorg export is byte-for-byte the same.
- The dependency test passes.
- No moved test lost an assertion: compare the count of `assert`/`expect` per file before and after, and list any change.
- D74 and D76 are marked Accepted by a person.

## Unproven until done

- Whether the reusable audit functions are enough for every module, or a module will want its own guards.
- Whether one ledger per space is enough. A space may later want a second ledger, such as a separate fund.
- Turning a module off for a space that already has data in it. The plan refuses new commands, but it does not hide old data.
