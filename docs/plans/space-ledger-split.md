# Plan: split spaces from ledgers (D73, D74)

**What changes.** Today a ledger holds both the people and the books. After this plan, a **space** (an event or a group) owns members, the people roles (owner, organizer, participant) and invites. A **ledger** belongs to one space and owns entries, postings, the money roles (treasurer, auditor) and visibility. Behaviour seen through the API stays the same, apart from ids and routes.

**When.** After the model-based tests and the scenarios are merged on `slice-1`, and after a person accepts D74. Nothing has shipped, so the schema changes go into `0001_init.sql` in place.

**How it is run.** The steps are coupled, so one owner does them in order, one commit per step, each green before the next (D70; pstack: sequence verifiable units). The owner adapts tests and may not weaken any (D66). A renamed test keeps every assertion it had.

## Steps in landing order

| Step | Change | Depends on |
|---|---|---|
| S1 | Domain shapes | none |
| S2 | Permission model | S1 |
| S3 | Database schema and services | S1 |
| S4 | Commands and catalog | S2, S3 |
| S5 | HTTP and MCP edge | S4 |
| S6 | Model, scenarios and docs | S4, S5 |

S2 and S3 touch different files and can be done in parallel by two workers, then merged before S4.

## S1. Domain shapes

- [ ] Depends on: nothing.
- [ ] Files: `packages/domain/src/ids.ts`, `records.ts`, `forms.ts`.
- [ ] Change:
  - Add `SpaceId`, a class `Space` (id, orgId, kind, slug, name, status) and `SpaceKind` (moved from `LedgerKind`).
  - `Ledger` keeps id, spaceId, currency and status.
  - `Member` and `Invite` take `spaceId` in place of `ledgerId`.
- [ ] Result: `pnpm typecheck` lists every caller to move, and nothing else changes yet.
- [ ] Verify: `pnpm typecheck` is clean after the callers are moved, and `pnpm vitest run spec/properties` passes.

## S2. Permission model

- [ ] Depends on: S1.
- [ ] Files: `authz/model.fga`, `authz/model.fga.yaml`, `packages/authz/src/*`, `spec/authz/*`.
- [ ] Change:
  - Add `type space` with `org`, `owner`, `organizer` and `participant: [user, member#user]`, and `can_manage_members`.
  - `member` gets `define space: [space]`.
  - `ledger` gets `define space: [space]`. Its `owner`, `organizer` and `participant` become `... or owner from space` and so on.
  - `treasurer`, `auditor`, the visibility relations and the money actions stay on the ledger.
  - `Tuples`, `Obj` and `Authz.roles` follow. `roles` reports the roles held on the space and on its ledger.
- [ ] Result: the same people may do the same things as before. A role on one space reaches only that space's ledger.
- [ ] Verify:
  - `fga model test` passes, with new cases for roles inherited from the space and for a space that has no ledger.
  - `pnpm vitest run spec/authz spec/regressions` passes.
  - The property test's evaluator includes spaces.

## S3. Database schema and services

- [ ] Depends on: S1.
- [ ] Files: `packages/db/migrations/0001_init.sql`, `0002_outbox.sql` (if it names ledgers), `packages/db/src/*`, `spec/guards/*`.
- [ ] Change:
  - New table `spaces` (id, org_id, kind, slug, name, status, settings, created_at), unique (org_id, slug), with the audit trigger and column grants.
  - `ledgers` loses org_id, kind, slug and name, and gains `space_id` (unique for now: one ledger per space).
  - `members` and `invites` take `space_id`. Their composite keys become (id, space_id).
  - The posting trigger `egre_posting_member` also checks that the member's space is the ledger's space.
  - A `Spaces` service is added. `Members` and `Invites` take a `SpaceId`.
- [ ] Result: every guard still holds. A posting whose member belongs to another space is refused by the database.
- [ ] Verify:
  - `pnpm vitest run spec/guards spec/regressions` passes.
  - A new guard: a member of space A on a posting in space B's ledger is refused.
  - A new guard: the audit trigger records spaces.

## S4. Commands and catalog

- [ ] Depends on: S2 and S3.
- [ ] Files: `packages/commands/src/*`, `spec/commands/*`.
- [ ] Change:
  - `space.create` replaces `event.create`. It creates the space and its ledger, and the creator becomes owner of the space and a linked member.
  - `member.*`, `invite.*` and `role.*` take `spaceId`. `role.grant` for admin writes organizer on the space and treasurer on the ledger.
  - The money and read commands keep `ledgerId`.
  - `ledgerOf` in the contract becomes `scopeOf`, so the command log and row changes name a space or a ledger.
- [ ] Result: the 14 commands work as before.
- [ ] Verify: `pnpm vitest run spec/commands` passes, and the catalog structural test passes.

## S5. HTTP and MCP edge

- [ ] Depends on: S4.
- [ ] Files: `apps/api/src/Api.ts`, `handlers.ts`, `Mcp.ts`, `test-support/*`, `spec/edge/*`.
- [ ] Change: routes for people move under `/v1/spaces/{spaceId}/...` (members, invites, roles). Money stays under `/v1/ledgers/{ledgerId}/...`. `POST /v1/spaces` replaces `POST /v1/events`.
- [ ] Result: `/openapi.json` shows the new routes, and the MCP tools are unchanged apart from their inputs.
- [ ] Verify:
  - `pnpm vitest run spec/edge` passes.
  - `spec/edge/main.test.ts` starts the real process and drives it over HTTP.

## S6. Model, scenarios and docs

- [ ] Depends on: S4 and S5.
- [ ] Files: `spec/model/*`, the model-based test, `spec/scenarios/*`, `docs/accounting.md`, `docs/authz.md`, `docs/testing.md`, `CLAUDE.md`.
- [ ] Change: the reference model has spaces. The scenarios use space routes for people.
- [ ] Result: the Coorg golden file is unchanged, because the books do not change.
- [ ] Verify:
  - `pnpm test` passes in full, and so does one `EGRE_NIGHTLY=1` run of the model test.
  - `git diff spec/golden` is empty.

## Done means

- `pnpm typecheck`, `pnpm test` and `pnpm test:authz` pass.
- The Coorg export is byte-for-byte the same.
- No test lost an assertion: compare `grep -c "assert\|expect"` per renamed file before and after, and list any change in the report.
- D74 is marked Accepted by a person.

## Unproven until done

- Whether one ledger per space is enough. A space may later want a second ledger, such as a separate fund. The schema allows it once the unique index on `ledgers.space_id` is dropped. The permission model already allows it.
