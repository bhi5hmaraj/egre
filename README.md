# Egre

Egre (from *egregore*, the shared being a group makes) is a platform for group coordination: the shared base that groups run on. A group might be a set of friends, a retreat, a festival or a community. People in it hold roles, do things together and need to trust what the others did.

Egre gives every such group one shared base:

- **Spaces**: a group or an event. A space owns its people, their roles and the invites (D74).
- **Commands**: every change goes through one `dispatch` function. It checks permissions, records who acted (a person, a job or an agent) and writes the audit trail. Nothing changes any other way.
- **Permissions**: one OpenFGA model, split by module, answers "who may do what here".
- **Agents as members**: agents use the same commands through MCP, and the same rules hold them.

On that base sit **modules**. Each module solves one kind of coordination and brings its own commands, tables, permission rules and tests (D75, D76). A space turns on the modules it needs.

## Money is the first module

Money is where groups lose trust first, so it comes first. The accounting module does what an expense-splitting app does, and keeps real double-entry books underneath, so that organizers can run an event's funds in the open.

- **Groups**: friends, flatmates and trips. Add an expense, split it, see who owes whom, settle up.
- **Events**: retreats, festivals and community gatherings. Organizers hold and spend money, participants pay tickets or give on a sliding scale, and everyone sees where the money went.
- **Orgs**: a community that runs many events, with shared people, roles and branding.

Every ledger belongs to a space. Every number comes from entries whose postings sum to zero, so any balance can be traced back to the entries that make it.

Later modules use the same base, for example schedules and sessions, tasks and shifts, or decisions and votes. They come only when a real group needs them. None is planned yet.

## Stance

- **Open by default.** People in a group can see what was done and who did it. Hiding something is a choice the group makes on purpose.
- **Trust comes from the record.** History is never edited. Mistakes are fixed by new entries that undo old ones.
- **The database holds the rules.** The most important rules are also checked by Postgres, so a bug in the app cannot break them.
- **Agents help, people decide.** Agents can draft anything. They cannot move money or change roles on their own.
- **Small core, real modules.** The core knows people, roles, spaces and commands. It knows nothing about money. Each module stays in its own lane.

## Status

Slice 1 is built: the core, the accounting module, the HTTP API and MCP, with tests against real Postgres and OpenFGA. The first release reconciles one past retreat (D49). Egre is split into a core and modules ([docs/plans/core-and-modules.md](docs/plans/core-and-modules.md)): people are under `/v1/spaces/{spaceId}/...` and money under `/v1/ledgers/{ledgerId}/...`. A small web app in `apps/web` (Vite and React) covers the main journeys: sign in with Clerk, your events, members (added by email, they join when they sign in; D81) and their roles, which an owner sets (D82), recording and reversing expenses, balances, insights (charts of an event's money), history and invites. The API serves it at `/`.

## Stack

One backend serves every client (D19): a TypeScript modular monolith written with Effect 4 (D53 to D60), on Node 24, with PostgreSQL through Effect SQL, OpenFGA for permissions, Clerk for sign-in (D79) and pg-boss for jobs. It is hosted in its own Railway project. The core lives in `packages/` (`domain`, `db`, `authz`, `commands`), each module lives in `modules/` (accounting, with the ledger core, is in `modules/accounting`), and the server is `apps/api`. Every write is a command run through one `dispatch` function, which checks permissions, records the actor and writes the audit trail (D36 to D41). People, jobs and agents (through MCP, D44) all use the same commands. The reasons, the alternatives and their trade-offs are in [docs/decisions.md](docs/decisions.md).

## Documents

| Document | What it covers |
|---|---|
| [CLAUDE.md](CLAUDE.md) (also [AGENTS.md](AGENTS.md)) | Guide for agents: invariants, how the backend fits together, and Effect 4 practices checked against the pinned version |
| [docs/spec.md](docs/spec.md) | The product: modes, features, screens, views, phases |
| [docs/accounting.md](docs/accounting.md) | The ledger model, entry kinds, funding models, rounding, Ledger export |
| [docs/authz.md](docs/authz.md) | Roles, permissions and visibility, with OpenFGA |
| [docs/bank-import.md](docs/bank-import.md) | Importing bank statements and categorizing them with Jev |
| [docs/testing.md](docs/testing.md) | How Egre is tested: properties, model-based tests, scenarios, faults and database guards |
| [docs/plans/core-and-modules.md](docs/plans/core-and-modules.md) | The plan for splitting Egre into a core and modules |
| [docs/deploy.md](docs/deploy.md) | Running Egre locally and on Railway: services, environment variables, the Docker image |
| [docs/tech-debt.md](docs/tech-debt.md) | Shortcuts, known gaps and clean-ups Egre owes, and what removes each |
| [docs/decisions.md](docs/decisions.md) | Every important decision: context, alternatives, trade-offs and the choice. Open questions |
| [fga.mod](fga.mod) | The OpenFGA model: the core in [packages/authz/core.fga](packages/authz/core.fga), and each module's own file, such as [modules/accounting/accounting.fga](modules/accounting/accounting.fga). Tested by [fga.tests.yaml](fga.tests.yaml) |

Test the authorization model with the [OpenFGA CLI](https://github.com/openfga/cli):

```bash
fga model test --tests fga.tests.yaml
```
