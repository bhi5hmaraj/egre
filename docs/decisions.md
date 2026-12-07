# Decisions

Each decision has a number so that other documents can refer to it. A decision changes only by a new entry that replaces it.

## Made

**D1. The name is Egre**, from *egregore*: the shared being that a group makes. It fits the model: each group or event is an entity with its own books.

**D2. Double-entry books.** Each group and each event is an accounting entity with its own chart of accounts. Every entry has postings that sum to zero in each currency. Balances, reports and views are all computed from postings. See [accounting.md](accounting.md).

**D3. Entries are never changed.** An edit is a reversal and a new entry, linked to each other. Each ledger numbers its entries in order with no gaps, and each entry has one canonical serialization. A hash chain can then be added later without migrating data (D10).

**D4. Orgs from the start.** An org owns events and groups, has its own roles, and gives its branding to receipts.

**D5. Each event chooses its funding model**: cost split, fixed ticket, sliding scale, donations, or a mix. A sliding scale lets people decide what to give after the event, from what it cost and how it went. See [accounting.md § Funding models](accounting.md#funding-models).

**D6. Participants of an event see aggregates and their own detail.** No participant sees another participant's contributions or balance. Treasurers, owners and auditors see everything. Owners can widen or narrow this for each ledger. See [authz.md](authz.md).

**D7. Authorization by OpenFGA from the start**, with relationship-based roles on orgs, ledgers, entries and receipts. See [authz.md](authz.md) and [../authz/model.fga](../authz/model.fga).

**D8. Ledger export, no import.** Egre exports GNU Ledger journals that `ledger` and `hledger` read. An export holds only what the person exporting may see. See [accounting.md § Ledger export](accounting.md#ledger-export).

**D9. Bank statements can be imported** and categorized by rules, then by models (D14), with a person reviewing every row before it is posted. See [bank-import.md](bank-import.md).

**D10. No hash chain in the first version.** D3 keeps it cheap to add.

**D11. Customised receipts and statements**: contribution receipts, per-participant statements, vendor vouchers and an event's closing report, with org or event branding and receipt numbers in sequence per ledger.

**D12. Egre records money; it does not move it.** Payments happen outside Egre and are recorded as entries, by hand or from a bank statement.

**D13. One currency per ledger** in the first version. Postings still carry a currency, so several currencies can come later.

**D14. Bank rows are categorized with Jev**, TypeSafe AI's model for typed decisions, behind the same interface as the other categorizers. See [bank-import.md](bank-import.md).

## Proposed, not yet agreed

**P1. Stack.** A TypeScript monorepo with pnpm, Postgres with Drizzle, and OpenFGA, the same as Gritty, so that deploy, authorization tests and patterns carry over. The web client depends on Q1.

**P2. Groups see everything by default.** In a group of friends, members see each other's expenses and balances, as in other expense-splitting apps. D6 applies to events. Both are settings on the ledger.

**P3. Expense lines are visible to participants by default.** Participants of an event see each expense: its vendor, amount, category and bill. They do not see who else consumed it or what anyone else paid in. The owner can reduce this to totals by category.

**P4. Small groups are hidden in aggregates.** A breakdown over fewer than 3 people is merged with another or shown as "fewer than 3", so that an aggregate cannot reveal one person's amount.

**P5. Organizers do not see individual contributions by default.** Treasurers, owners and auditors do. This keeps sliding-scale giving private from most of the team. The owner can let organizers see them.

## Open questions

- **Q1. Platform.** A mobile-first PWA, a native app with Expo, or web first?
- **Q4. Scale.** How many participants and entries does a large event have?
- **Q6. Legal receipts.** Do any receipts need to be legal documents, such as 80G donation receipts or GST invoices?
