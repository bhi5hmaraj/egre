# Egre

Egre (from *egregore*, the shared being a group makes) keeps the money of groups and events. It does what an expense-splitting app does, and it keeps real double-entry books underneath, so that organizers can run an event's funds in the open.

- **Groups**: friends, flatmates and trips. Add an expense, split it, see who owes whom, settle up.
- **Events**: retreats, festivals and community gatherings. Organizers hold and spend money, participants pay tickets or give on a sliding scale, and everyone sees where the money went.
- **Orgs**: a community that runs many events, with shared people, roles and branding.

Every group and event has its own books. Every number in the app comes from entries whose postings sum to zero, so any balance can be traced back to the entries that make it.

## Status

Design. No code yet. The first release reconciles one past retreat (D49).

## Stack

One backend serves every client (D19): a TypeScript modular monolith written with Effect 4 (D53 to D60), on Node 24, with PostgreSQL through Effect SQL, OpenFGA for permissions and pg-boss for jobs. It is hosted in its own Railway project. The ledger core is a pure TypeScript package that the server and the clients share. Every write is a command run through one `dispatch` function, which checks permissions, records the actor and writes the audit trail (D36 to D41). People, jobs and agents (through MCP, D44) all use the same commands. The reasons, the alternatives and their trade-offs are in [docs/decisions.md](docs/decisions.md).

## Documents

| Document | What it covers |
|---|---|
| [CLAUDE.md](CLAUDE.md) (also [AGENTS.md](AGENTS.md)) | Guide for agents: invariants, how the backend fits together, and Effect 4 practices checked against the pinned version |
| [docs/spec.md](docs/spec.md) | The product: modes, features, screens, views, phases |
| [docs/accounting.md](docs/accounting.md) | The ledger model, entry kinds, funding models, rounding, Ledger export |
| [docs/authz.md](docs/authz.md) | Roles, permissions and visibility, with OpenFGA |
| [docs/bank-import.md](docs/bank-import.md) | Importing bank statements and categorizing them with Jev |
| [docs/testing.md](docs/testing.md) | How Egre is tested: properties, model-based tests, scenarios, faults and database guards |
| [docs/decisions.md](docs/decisions.md) | Every important decision: context, alternatives, trade-offs and the choice. Open questions |
| [authz/model.fga](authz/model.fga) | The OpenFGA model, tested by [authz/model.fga.yaml](authz/model.fga.yaml) |

Test the authorization model with the [OpenFGA CLI](https://github.com/openfga/cli):

```bash
fga model test --tests authz/model.fga.yaml
```
