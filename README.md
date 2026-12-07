# Egre

Egre (from *egregore*, the shared being a group makes) keeps the money of groups and events. It does what an expense-splitting app does, and it keeps real double-entry books underneath, so that organizers can run an event's funds in the open.

- **Groups**: friends, flatmates and trips. Add an expense, split it, see who owes whom, settle up.
- **Events**: retreats, festivals and community gatherings. Organizers hold and spend money, participants pay tickets or give on a sliding scale, and everyone sees where the money went.
- **Orgs**: a community that runs many events, with shared people, roles and branding.

Every group and event has its own books. Every number in the app comes from entries whose postings sum to zero, so any balance can be traced back to the entries that make it.

## Status

Design. No code yet.

## Documents

| Document | What it covers |
|---|---|
| [docs/spec.md](docs/spec.md) | The product: modes, features, screens, views, phases |
| [docs/accounting.md](docs/accounting.md) | The ledger model, entry kinds, funding models, rounding, Ledger export |
| [docs/authz.md](docs/authz.md) | Roles, permissions and visibility, with OpenFGA |
| [docs/bank-import.md](docs/bank-import.md) | Importing bank statements and categorizing them with an LLM |
| [docs/decisions.md](docs/decisions.md) | Decisions made so far, and open questions |
| [authz/model.fga](authz/model.fga) | The OpenFGA model, tested by [authz/model.fga.yaml](authz/model.fga.yaml) |

Test the authorization model with the [OpenFGA CLI](https://github.com/openfga/cli):

```bash
fga model test --tests authz/model.fga.yaml
```
