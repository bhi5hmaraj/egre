# Roles, permissions and visibility

Egre decides who may do and see what with [OpenFGA](https://openfga.dev) (D7). The model is split by module (D76): [../fga.mod](../fga.mod) lists [../packages/authz/core.fga](../packages/authz/core.fga) (users, orgs, spaces, members) and [../modules/accounting/accounting.fga](../modules/accounting/accounting.fga) (ledgers, entries, receipts, bank imports). [../fga.tests.yaml](../fga.tests.yaml) tests them together.

## Roles

**Roles depend on context (D50).** A user has no global role. Every role is a relation between a user and one ledger or org, so Asha can keep the books of one retreat and only attend another. Every permission check asks about one ledger.

**Members before accounts (D47).** Each ledger has its own member records, which exist before people sign up. Entries, receipts and the participant role name `member:x#user`. Claiming an invite writes one tuple, `user:ravi user member:x`, and everything already recorded for that member becomes visible to Ravi.

**Org roles** reach into every ledger of the org:

| Role | In the org's ledgers |
|---|---|
| owner | Owner of every ledger, and finance |
| admin | Owner of every ledger |
| finance | Auditor of every ledger: sees the full books, changes nothing |
| member | Belongs to the org. Sees nothing in a ledger without a ledger role |

**Ledger roles.** A person can hold several. An organizer who also attends is an organizer and a participant.

| Role | Who | Does |
|---|---|---|
| owner | Whoever created the ledger, or an org admin | Everything, plus roles, the visibility policy and closing the books |
| organizer | The core team | Manages members, approves expenses, reverses entries |
| treasurer | Whoever holds or counts money | Records payments, contributions and custody, issues receipts, imports bank statements |
| auditor | A committee, sponsor or donor | Reads everything and changes nothing. Access can expire on a date |
| participant | An attendee or group member | Submits expenses and sees what the policy allows |

## What each role sees

Data falls into three tiers:

| Tier | What it holds |
|---|---|
| **Summary** | Totals: income by source, spending by category, the cost per head, the coverage meter, custody totals, the Sankey view at aggregate level |
| **Expenses** | Each spending entry: its date, vendor, amount, category and bill. Not who consumed it or who fronted it |
| **Member detail** | What each person paid, gave, owes or is owed, and who took part in each split |

Every person also sees **their own detail**: their account, their statement, their receipts and every entry they are a party to. On an entry they share with others, they see their own posting and the others summed, unless they may see member detail.

Defaults:

| | Summary | Expenses | Member detail |
|---|---|---|---|
| Event participant | Yes | Yes (D16) | Own only (D6) |
| Group member | Yes | Yes | Yes (D15) |
| Organizer | Yes | Yes | Own only, unless the owner allows it (D18) |
| Treasurer, owner, auditor, org finance | Yes | Yes | Yes |
| Anyone with the link | Only if the owner makes the summary public | No | No |

**The owner changes the policy by writing tuples, not code.** For example:

| To | Write or delete |
|---|---|
| Let participants see expenses | `ledger:x#participant` as `expense_viewer` of `ledger:x` |
| Let participants see only the totals | `ledger:x#participant` as `summary_viewer` of `ledger:x` |
| Let organizers see member detail | `ledger:x#organizer` as `member_detail_viewer` of `ledger:x` |
| Make the summary public | `user:*` as `summary_viewer` of `ledger:x` |

**Small groups are hidden in aggregates (D17).** A total over fewer than 3 people would reveal amounts, so the summary merges or masks it. The threshold is a setting on the ledger.

## Permissions

| Permission | Who has it |
|---|---|
| `can_view_summary` | Summary viewers, and everyone who may see expenses |
| `can_view_expenses` | Expense viewers, organizers, treasurers, auditors |
| `can_view_member_detail` | Treasurers, auditors, and roles the owner adds |
| `can_submit_expense` | Participants, organizers, treasurers |
| `can_approve_expense` | Organizers, treasurers |
| `can_record_money` | Treasurers |
| `can_manage_members` | Organizers |
| `can_manage_roles`, `can_change_visibility`, `can_close` | Owners |
| `can_issue_receipt`, `can_import_statement` | Treasurers |
| `can_export_full` | Those who see both expenses and member detail. Everyone else exports their own view ([accounting.md § Ledger export](accounting.md#ledger-export)) |

On entries:

| Permission | Who has it |
|---|---|
| `can_view` | Parties to the entry, its submitter, expense viewers if it is a spending entry, and member-detail viewers |
| `can_view_all_parties` | Member-detail viewers |
| `can_reverse` | Those who may approve expenses |

On receipts:

| Permission | Who has it |
|---|---|
| `can_view` | The recipient and member-detail viewers |
| `can_void` | Treasurers |

## How the app uses it

- **OpenFGA decides which objects a person may see; the app decides which fields.** The API never sends raw postings to a client. It builds a projection for the viewer's tier (summary, expenses or member detail) and sums what they may not see. One function builds every projection, and screens, exports, receipts and the Sankey view all use it.
- **Check the ledger first, then entries.** A list of entries checks `can_view_member_detail` on the ledger once. If that passes, the list is everything. If not, the list comes from the database: spending entries if the viewer may see expenses, plus the entries the viewer is a party to. Per-entry checks are for single objects, not for lists, because `ListObjects` over thousands of entries is slow.
- **The database and OpenFGA change together.** A change to roles or policy writes its tuples to an outbox in the same database transaction, and a worker sends them to OpenFGA. `party`, `spending_of` and `ledger` tuples are written the same way when an entry is posted.
- **Changes of roles and policy are in the activity log.** Who made Bob an auditor, and when, is itself a question of transparency.
- **Every change to the model comes with tests.** `fga model test` runs in CI.
