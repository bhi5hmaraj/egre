# Egre: product spec

## Modes

| Mode | For | Money |
|---|---|---|
| **Group** | Friends, flatmates, trips, couples | People pay for each other and settle up |
| **Event** | Retreats, festivals, community gatherings | Organizers hold and spend a fund; participants pay tickets, split costs or give on a sliding scale |
| **Org** | A community that runs many events | Shared people, roles, branding and, if it wants, its own books |

Two people can also share expenses without a group; Egre keeps a hidden two-person group for them.

## Spaces and modules

A group or an event is a **space** (D74). The space owns its people, their roles, its invites and its history, whatever the group does together. What it does comes from **modules** (D75, D76). A new space turns on the app's default modules in the same call, and the app turns on accounting by default, so an event has its books from the start. The space's owner can turn on another module later. Money is the first module: turning on accounting opens the space's books, a **ledger**, and everything below about money happens in that ledger. A later module, such as schedules or tasks, uses the same people and roles.

In the API, people are under `/v1/spaces/{spaceId}/...` and money is under `/v1/ledgers/{ledgerId}/...`.

**People.** A space's members exist before they have an account (D47). An organizer adds each one by name, and by email if they know it. A member with an email becomes the person who signs in with that verified address, at once or at their first sign-in, and the event is in their list (D81). A member without one joins through an invite link (D48).

## Features

### Everything an expense-splitting app does

- Groups, and expenses between two people
- Splits: equal, exact amounts, percentages, shares, and equal with adjustments
- Several payers on one expense
- Itemized bills: each line goes to the people who had it
- Recurring expenses
- Balances, "simplify debts" and settling up
- Comments and photos on expenses
- Activity feed, reminders and notifications
- Categories, totals and spending over time
- People without an account, invited by phone or email
- Search, CSV export, and works offline

Egre records payments; it does not make them (D12). Settling up records a payment made elsewhere.

### What double-entry adds

- **"Why do I owe ₹430?"** Every balance opens to the entries that make it.
- **Edits keep history.** An edit is a reversal and a new entry, so undo and an audit trail come free (D3).
- **Ledger export** for people who keep books in `ledger` or `hledger` (D8).
- **Books for each event**: income, expenses, the result, and who holds the money.

### Events

- **Participants on each expense**: each expense is split among the people it was for. Sub-groups can be saved and reused ("boat people", "day 2 only").
- **Weights and tiers**: a child at half, a couple at two, a sponsor who covers a category.
- **Custody**: who holds how much of the fund, handovers between organizers, and counting the cash box against the books.
- **Funding models**: cost split, tickets, sliding scale, donations, or a mix (D5). For the sliding scale, participants see the real cost per head, a suggested range and a coverage meter.
- **Approvals**: participants submit expenses, and organizers or treasurers approve them.
- **Budget against actual**, by category.
- **Closing**: refund the surplus, ask for a deficit, or carry the result to the org.
- **Transparency**: a summary for participants or for anyone with the link, by the owner's choice ([authz.md](authz.md)).

### Receipts and statements (D11)

| Document | For |
|---|---|
| Contribution receipt | "You gave ₹6,000 to Coorg Retreat" |
| Payment receipt | A ticket or a settlement |
| Participant statement | What a person was charged, consumed, paid and gave, and the balance |
| Vendor voucher | A payment from the fund, with its bill |
| Closing report | An event's books for its participants, sponsors or committee |

- **Branding** from the org or the event: logo, colours, the treasurer's signature line, and optional tax fields such as GSTIN or PAN.
- **Language and number format** of the reader's locale.
- **Receipt numbers** in sequence for each ledger, with no gaps, so that a missing receipt is noticed.
- Each document shows only what its reader may see. At closing, every participant's statement is made at once and sent by email (and later by WhatsApp through Gritty).

### Bank statement import

Upload a statement, review the proposed entries, post them. See [bank-import.md](bank-import.md).

## Views

Every view is built from the viewer's projection of the books ([authz.md § How the app uses it](authz.md#how-the-app-uses-it)), so a participant never sees in a chart what they could not see in a list.

| View | Shows | Best for |
|---|---|---|
| **Insights** | Tiles for what was collected, spent and left and how many people; spending by category and by day or week; each member's net, owes or is owed; and where the money came from and went, as two bars of the same total | The first look at an event's money, at the top of its page. Built: the other views are not yet |
| **Sankey** | Sources (tickets, contributions, donations, people who fronted money) → holders (custody, bank) → categories → sub-groups | Where an event's money came from and went. The main transparency view |
| **Bipartite graph** | People on one side and entries on the other. An edge is a person funding or consuming an entry, as thick as its amount | Following one person or one category; it scales to large events |
| **Hypergraph** | Each entry is a hull around its people, with an arrow from payers to consumers | Small groups, and explaining one balance |
| **Debt graph** | Who owes whom, before and after simplifying, with the change animated | Settling up |

**Insights** come from one read, `GET /v1/ledgers/{ledgerId}/insights`, summed in Postgres from the posted entries ([accounting.md § Insights](accounting.md#insights)), so every number traces back to entries and a reversal leaves no trace. The charts are plain SVG drawn by the app, each with a tooltip on hover or focus and a table view. Because the read lists each member's position, only those who see member detail get it; an event's participants see "Only the organizers can see this for now" (TD14).

The bipartite graph is the incidence graph of the hypergraph: the same data, drawn two ways. All views share filters (period, category, sub-group, person) and a time scrubber that replays the books entry by entry.

For people who are hidden from the viewer, the views use aggregate nodes such as "Participants (23)".

**Simplifying debts.** Finding the fewest payments is NP-hard. Egre settles with at most n−1 payments by a greedy method, finds the exact minimum for small groups, and can be limited to payments between people who already share expenses.

## Experience

- **Adding an expense takes a few seconds.** The last payer and split are the default, people are chips, and one line of text works: `dinner 2400 ravi paid, me meera ravi`.
- **Balances first, ledger second.** The home screen says who owes whom and how to settle. The ledger is one tap away, never in the way.
- **No accounting words** unless the person turns on the books view. Debit and credit become paid, share, holds and owes.
- **Fast everywhere**: changes show at once and sync later, and the app works offline.

## Phases

The first release (D49) comes before these phases. It takes the parts of phases 0 and 2 needed to reconcile one past retreat: the core, event books, roles and invites, the participant view, the Ledger export, the audit trail and the MCP server.

| Phase | Delivers |
|---|---|
| 0. Foundations | The repo and stack; the ledger core as a library (entries, validation, splits and rounding, balances, Ledger export) with tests against `ledger` and `hledger`; the OpenFGA model and its tests |
| 1. Groups | Sign-in, groups, expenses and every split, balances, settling up, simplifying debts, activity, export |
| 2. Events and orgs | Orgs, roles and visibility; custody, funding models and approvals; summaries and the Sankey view; receipts and statements; closing |
| 3. Bank import | Upload, extraction, matching, rules, memory, LLM categorization, review |
| 4. More views and polish | The bipartite graph, hypergraph and debt graph; itemized bills from photos; recurring expenses; several currencies; the hash chain (D10) |

Open questions are in [decisions.md](decisions.md).
