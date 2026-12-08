# Accounting model

Egre keeps double-entry books in its accounting module (D75, D76), in `modules/accounting`. This document says what a ledger holds, which entries the app writes, and how it exports them.

## The entity

Each group and each event is a **space** of the core (D74). The space owns its people, their roles, its invites and its history. When the space turns accounting on, the space gets its own books, called a **ledger** (D2): one ledger per space for now. The app turns accounting on when the space is made (`space.create`, `POST /v1/spaces`), unless its creator names other modules; the owner can turn it on later (`module.enable`, `POST /v1/spaces/{spaceId}/modules`). Either way the core runs accounting's `ledger.open`, nested in the same transaction (D76), and returns the new ledger with the space. An org may later have a ledger too, for money it keeps between events. A person is never an entity: a person is a member of the space, and appears in its ledger through accounts that name that member.

## Chart of accounts

| Account | Holds | Sign |
|---|---|---|
| `Assets:Custody:<person>` | Ledger money that a person holds in hand or in their own account | Positive: they hold money of the ledger |
| `Assets:Bank:<name>` | Money in an account of the ledger or org | Positive: money in the account |
| `Assets:Members:<person>` | A person's balance with the ledger as a participant | Positive: they owe the ledger. Negative: the ledger owes them |
| `Income:Tickets` | Fixed fees charged to participants | |
| `Income:Contributions` | Sliding-scale and voluntary gifts from participants | |
| `Income:Donations` | Gifts from people who are not participants | |
| `Income:Sponsorship` | Sponsors | |
| `Income:CostRecovery` | The other side of splitting a cost among people | |
| `Expenses:<category>[:<sub>]` | What the money was spent on | |
| `Equity:Surplus` | A closed ledger's result, before it is refunded or carried | |

A person can have several accounts in one ledger. An organizer who is also a participant has `Assets:Custody:asha` for the money she holds for the event and `Assets:Members:asha` for her own share. Her own share is never mixed with the fund she holds.

## Entries and postings

- An **entry** has a date, a payee, a memo, a kind, a creator and its postings. A ledger numbers its entries 1, 2, 3 and so on, with no gaps (D3).
- A **posting** has an account, an amount in minor units (paise or cents) as a 64-bit integer, a currency, and dimensions such as tags or a sub-group.
- **The postings of an entry sum to zero in each currency.** The database refuses an entry that does not, with a constraint checked at commit.
- **Entries are never changed or deleted.** To fix one, Egre writes a reversal (the same postings negated) and a new entry. Both link to the original. The activity feed shows them as one edit.
- **A draft is not an entry.** A participant's submitted expense waits in a separate table until someone approves it. Drafts never change a balance.
- **Balances** are sums of postings. They are kept in a materialized table and can always be recomputed.

## Entry kinds

The app shows forms, not postings. Each form writes one entry of one kind:

| Kind | Example | Postings |
|---|---|---|
| `spend` | The fund pays the homestay | Dr `Expenses:Accommodation`, Cr `Assets:Custody:asha` |
| `spend` (fronted) | Dev pays the boat himself | Dr `Expenses:Activities`, Cr `Assets:Members:dev` |
| `split` | The boat cost is split among 3 people | Dr `Assets:Members:<each>` by weight, Cr `Income:CostRecovery` |
| `spend+split` | Both of the above, from one form | Both sets in one entry |
| `charge` | A ticket for each participant | Dr `Assets:Members:<each>`, Cr `Income:Tickets` |
| `payment` | Ravi pays his ticket to Asha | Dr `Assets:Custody:asha`, Cr `Assets:Members:ravi` |
| `contribution` | Meera gives ₹6,000 on the sliding scale | Dr `Assets:Members:meera`, Cr `Income:Contributions`; Dr `Assets:Custody:asha`, Cr `Assets:Members:meera` |
| `donation` | A well-wisher gives ₹10,000 | Dr `Assets:Custody:asha`, Cr `Income:Donations` |
| `reimbursement` | The fund pays Dev back | Dr `Assets:Members:dev`, Cr `Assets:Custody:asha` |
| `handover` | Asha gives the cash box to Dev | Dr `Assets:Custody:dev`, Cr `Assets:Custody:asha` |
| `settlement` | In a group, Bob pays Alice directly | Dr `Assets:Members:alice`, Cr `Assets:Members:bob` |
| `close` | The ledger closes | See [Closing](#closing) |

A Splitwise-style group uses only `spend` (fronted), `split` and `settlement`. Its books have no custody or income accounts beyond `Income:CostRecovery`.

A contribution always posts through the member's account, even when it is paid at once. The member's statement then lists every rupee they gave.

## Funding models

Each event chooses one or more (D5):

| Model | How it is written |
|---|---|
| Cost split | Each expense is split among the people it was for, as in a group |
| Fixed ticket | A `charge` to each participant, then `payment` entries as they pay. Tiers or weights set different prices |
| Sliding scale | No charge. After the event, participants see what it cost and give what they decide, written as `contribution` entries |
| Donations | `donation` entries from people outside the event |
| Mixed | For example, a ticket for the stay, a split for optional activities and a sliding scale for the rest |

**The sliding scale needs good numbers.** After the event, each participant sees:

- the real cost per head: total expenses over the number of people, weighted if the event uses weights
- a suggested range around it, set by the organizers, for example 0.5× to 1.5×
- a meter: "₹1.9L of ₹2.4L covered; 18 of 30 have given"
- how the money was spent, by category, with the Sankey view

These are aggregates. What any one person gave is visible only to that person and to those allowed to see member detail ([authz.md](authz.md)).

## Insights

`GET /v1/ledgers/{ledgerId}/insights` (`ledger.insights`) gives the numbers behind the event page's charts. Postgres sums them from the posted postings, so a reversal and the entry it reverses cancel out, and every number is a sum of entries:

- **Money in**, by source: each `Income:<source>` balance, negated. `CostRecovery` is shown as "shared costs".
- **Spending**, by category: each `Expenses:<category>` balance, subcategories included; and by day, from the first day with spending to the last. When those days are more than 60 apart, it is by week, from Monday.
- **What is left**: `Assets:Bank:*` and `Assets:Custody:*` (cash people hold for the event).
- **Owed by members**: the sum of every `Assets:Members:*`. Money in = spent + left + owed by members (+ any other account, such as `Equity` after closing).
- **Each member**: *net* is their `Assets:Members:<handle>` balance (positive: they owe the event). *Share* is what that account was charged against income in the same entry: their ticket, their part of a split, a contribution. *Paid* is share − net: what they paid in or paid for, less what was paid back to them.
- **Entries**: how many entries the books hold, reversals included.

It shows each member's position, so it needs the right to see member detail, as the balances do. Participants of an event are refused it for now (TD14).

## Rounding

₹100 split 3 ways is 3333, 3333 and 3334 paise. Egre splits by the largest remainder: each share is rounded down, and the paise left over go one at a time to the largest remainders. Ties go to the person listed first in the split (D61). The same input always gives the same split, and the split always sums to the total.

## Closing

When an event closes, its owner chooses what to do with the result:

- **Surplus**: refund it in proportion to what each person paid, carry it to the org's ledger, or keep it as a reserve.
- **Deficit**: ask for more, split by the event's weights, or let the org cover it.

Closing writes the closing entries (income and expenses into `Equity:Surplus`), then the refunds, calls or transfer. A transfer between two ledgers is two linked entries, one in each ledger, through `Liabilities:DueTo:<ledger>` and `Assets:DueFrom:<ledger>`.

## Currencies

Every posting carries a currency. The first version allows one currency per ledger (D13). Several currencies would later add conversion entries through `Equity:Conversion:<pair>`, each with the rate it used.

## Ledger export

Egre writes journals for [GNU Ledger](https://ledger-cli.org) that [hledger](https://hledger.org) also reads (D8). Export only; there is no import.

- One file per ledger, or one per org with a `<ledger-slug>:` prefix on every account.
- `commodity` and `account` directives first, so that `hledger check` passes in strict mode.
- Account names are slugs: no double spaces, no `;`, no leading or trailing spaces.
- Each transaction is written as `date * payee | memo`, with every amount explicit and metadata as tags:
  - `egre-entry`: the entry's number
  - `egre-kind`: its kind
  - `egre-links`: linked entries, such as a reversal and the entry it reverses
  - `egre-bill`: an attached bill
- Drafts are never exported.

**An export holds only what its exporter may see.** For a participant:

1. Their own postings are written as they are.
2. In each entry they can see, the postings of other people's member accounts are summed into `Assets:Members:others`.
3. Entries they cannot see are summed into one `aggregate` transaction per month.

Every account other than member accounts therefore keeps its true balance, so the participant's `ledger bal` agrees with the real books on custody, income and expenses.

The examples in [examples/](examples/) are the same retreat exported twice: [the full books](examples/retreat-full.ledger) and [Ravi's view](examples/retreat-ravi.ledger). Both pass `ledger bal` and `hledger check`. The export tests run every export through both tools.

## Tables

A sketch, not the full schema. The core's tables are in `public` (`packages/db/migrations`); accounting's are in the `accounting` schema (`modules/accounting/migrations`), and point at the core's spaces and members, never the other way:

```
-- the core
spaces       (id, org_id, kind: group|event, slug, name, status, settings)    -- D74
members      (id, space_id, handle, display_name, email null, phone null, user_id null)   -- D47
invites      (id, space_id, kind: member|admin|open, member_id null, email null,
              token_hash, expires_at, revoked_at null, claimed_by null)         -- D48
command_log  (id, name, module null, space_id null, input jsonb, actor, on_behalf_of null,
              request_id, idempotency_key, result jsonb, effects, at)           -- D36, D40, D76
row_changes  (id, table_name, row_id, space_id null, op, old jsonb, new jsonb,
              command_id null, txid, db_user, at)                              -- D40

-- accounting
ledgers      (id, space_id unique, currency, status, next_seq)
entries      (id, ledger_id, seq, date, kind, payee, memo, command_id, created_at,
              reverses_id null, reason null,
              source: manual|spreadsheet|bank_import|close|agent_draft, source_ref null)  -- D40, D42
postings     (entry_id, ledger_id, position, account, amount bigint, member_id null, space_id)
drafts       (id, ledger_id, space_id, submitted_by, payload jsonb, status, decided_by, decided_at)
snapshots    (id, ledger_id, space_id, kind, viewer, last_seq, data jsonb, shared_at)  -- D43
```

The app's database role may only insert into `entries`, `postings`, `command_log` and `row_changes` (D41). A generic trigger fills `row_changes` for every table that can change.

`unique (ledger_id, seq)` keeps the sequence free of gaps and repeats. A hash chain (D10) would later add `entries.hash` computed from the canonical serialization of the entry and the previous hash.
