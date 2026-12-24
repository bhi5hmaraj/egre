# Decisions

Each decision has a number that other documents refer to, and a status:

- **Accepted**: agreed, and the design follows it.
- **Proposed**: recommended, waiting for agreement.
- **Superseded**: replaced by a later decision, which it names.

A decision never changes in place. A new decision replaces it, and the old one stays as a record.

> **Paths that moved.** Decisions are records and are not edited, so some links below point at files that have since moved. The permission model that D7 and D47 link to as `authz/model.fga` now lives in [../fga.mod](../fga.mod), which lists the core's file ([../packages/authz/core.fga](../packages/authz/core.fga)) and each module's, such as [../modules/accounting/accounting.fga](../modules/accounting/accounting.fga); its tests are [../fga.tests.yaml](../fga.tests.yaml). The ledger core named as `packages/ledger` is now `modules/accounting/src/ledger` (D75, D76).

Each important decision gives its context, the options considered, what was chosen and why, and what the choice costs. Each option is judged on its merits for Egre, not on what another project happens to use. Smaller decisions take a few lines.

**Contents:** Product (D1 to D18), Backend and platform (D19 to D35), Commands, audit and agents (D36 to D45), Roles and invites (D46 to D52, D81, D82), First release (D49), Effect (D53 to D60), Ledger core (D61), Testing (D62 to D67, D72), Scope (D73 to D80, D83), How agents build Egre (D68 to D71), Open questions.

---

## Product

### D1. The name is Egre

Accepted · 2026-12-07

**Context.** The name should be short and ownable, and it has to suit groups of friends as well as retreats and communities.

**Meaning.** From *egregore*: the shared being that a group makes when it acts together. That is also the accounting model of the app: each group or event is an entity with its own books, apart from the people in it.

| Option | For | Against |
|---|---|---|
| **Egre** | Four letters. The meaning fits both the model and the community side. A web search found no app or company with the name | How to say it is not obvious, so people who hear it may not spell it. In writing it can read like *egress*, *ogre* or *agree*. *Egregore* sounds esoteric, which suits retreats more than flatmates |
| Egregore | Exact and searchable | Long, hard to spell, more esoteric |
| Kitty | Pooled money in Indian English ("put it in the kitty") | Generic, hard to own as a trademark, and the word has other uses |
| A descriptive name ("SplitBooks", "FairShare") | Explains itself | Forgettable, and most are taken |

**Chosen.** Egre.

**To do:**
- Pick one way to say it, and say it once on the site.
- Check the domains and handles.
- Search trademarks in India (classes 9 and 36) before the public launch.

### D2. Double-entry books

Accepted · 2026-12-07

**Context.** Expense-splitting apps store who paid and who shares, and compute debts from that. That is enough for friends. It cannot show who holds an event's cash, what an event earned and spent, or why a balance is what it is.

**Options:**
- **Splitting records only.** Simple, but they cannot produce an event's books.
- **Single-entry records with derived reports.** Every report needs its own code, and nothing checks that the reports agree.
- **Double-entry books.** Each entry's postings sum to zero.

**Chosen.** Double-entry. Each group and each event is an accounting entity with its own chart of accounts. Every entry's postings sum to zero in each currency, and every balance, report and view is computed from postings. See [accounting.md](accounting.md).

**Why:**
- One invariant, that postings sum to zero, checks every write.
- Custody, income, expenses and member balances all come from the same data.
- The Ledger export is a direct translation.

**Cost.** The app must hide the accounting behind simple forms, and the ledger core must be tested well.

### D3. Entries are never changed

Accepted · 2026-12-07

An edit is a reversal and a new entry, and the two are linked. Each ledger numbers its entries in order with no gaps, and each entry has one canonical serialization.

**Why:**
- Undo and an audit trail come free.
- Offline clients only ever append.
- A hash chain can be added later without migrating data (D10).

**Cost.** More rows, and the activity feed has to show a reversal and its replacement as one edit.

### D4. Orgs from the start

Accepted · 2026-12-07

An org owns events and groups, has its own roles, and gives its branding to receipts.

**Alternative.** Adding orgs later was rejected: org roles reach into every ledger's permissions (D7), so adding them later would mean migrating every permission tuple.

### D5. Each event chooses its funding model

Accepted · 2026-12-07

An event can use a cost split, a fixed ticket, a sliding scale, donations, or a mix. With a sliding scale, people decide what to give after the event, based on what it cost and how it went. See [accounting.md § Funding models](accounting.md#funding-models).

### D6. Event participants see aggregates and their own detail

Accepted · 2026-12-07

No participant sees another participant's contributions or balance. Treasurers, owners and auditors see everything. The owner can widen or narrow this for each ledger.

**Why.** A sliding scale only works if giving is private, and the transparency is about the fund, not about individuals. See [authz.md](authz.md).

### D7. Authorization with OpenFGA from the start

Accepted · 2026-12-07

**Context.** Permissions in Egre depend on relationships:
- Org roles reach into the org's ledgers.
- A person sees the entries they are a party to.
- Auditor access expires.
- Owners change visibility for each ledger.

| Option | For | Against |
|---|---|---|
| Role tables, with checks in code | No extra service | The rules spread through the code. Inheritance, usersets and expiry each need their own code, and the whole is hard to test |
| Postgres row-level security | The database enforces it | Rules written as SQL policies are hard to test and explain, and they depend on how each query is written |
| **OpenFGA** (relationships in the Zanzibar style) | One model file and one test file. Usersets, inheritance and conditions are built in. Open source, can be self-hosted, and has an SDK for every major language | One more service, and its tuples must be kept in step with the database |
| SpiceDB | A strong Zanzibar implementation with a mature schema language | Needs its own datastore setup, and its tooling suits gRPC-first teams |
| Permify | Similar to OpenFGA | A smaller community |
| Oso Cloud, Auth0 FGA | Someone else runs it | Cost, and our relationship data lives with someone else |

**Chosen.** OpenFGA, with relationship-based roles on orgs, ledgers, entries, receipts and bank imports. The model is in [../authz/model.fga](../authz/model.fga), and D28 covers hosting.

**Cost.**
- Tuples go to OpenFGA through an outbox (D31).
- OpenFGA decides which objects a person may see, but the app still decides which fields they see.

### D8. Ledger export, no import

Accepted · 2026-12-07

Egre exports GNU Ledger journals, which `ledger` and `hledger` both read. An export holds only what the person exporting it may see.

**Why export only.** Importing other people's journals would need mapping and validation that exporting does not. Export alone keeps the data portable.

### D9. Bank statements can be imported

Accepted · 2026-12-07

Rows are categorized by rules first, then by models (D14). A person reviews every row before it is posted. See [bank-import.md](bank-import.md).

### D10. No hash chain in the first version

Accepted · 2026-12-07

D3 keeps a hash chain cheap to add later.

### D11. Customised receipts and statements

Accepted · 2026-12-07

Egre produces contribution receipts, per-participant statements, vendor vouchers and an event's closing report. They carry org or event branding, and receipt numbers run in sequence per ledger. How PDFs are made is D33.

### D12. Egre records money; it does not move it

Accepted · 2026-12-07

Payments happen outside Egre. They are recorded as entries, by hand or from a bank statement.

**Why.** Moving money brings payment-provider onboarding, KYC and regulation, and none of Egre's value depends on it.

**Revisit if** people ask for settle-up links. UPI deep links are cheap, though they record an intent to pay, not a settlement.

### D13. One currency per ledger

Accepted · 2026-12-07

Every posting still carries a currency, so more currencies can come later without a migration.

### D14. Bank rows are categorized with Jev

Accepted · 2026-12-07

**Context.** Categorizing a bank row means choosing from a closed set: an entry kind, an account in the ledger's chart, and a member. That is a typed decision, not text generation.

| Option | For | Against |
|---|---|---|
| Rules only | Free and predictable | Every new payee needs a new rule |
| An LLM with structured output | Flexible, and can read context | Answers must be checked against the chart, and each row costs more |
| **Jev** (TypeSafe AI) | Built for typed decisions: its answers are values of the types we give it | Its accuracy figures are mostly TypeSafe's own, and it is in early access |

**Chosen.** Categorizers run in this order:
1. Rules.
2. Memory of past decisions.
3. Jev.
4. Claude, when Jev is not confident.

Claude also reads statements in formats that no parser knows. Jev becomes the default once the eval set in [bank-import.md](bank-import.md) has measured it.

### D15. Groups see everything by default

Proposed · 2026-12-07

In a group of friends, members see each other's expenses and balances, as in other expense-splitting apps. D6 applies to events. Both are settings on the ledger.

### D16. Event participants see each expense line by default

Proposed · 2026-12-07

Participants see each expense's vendor, amount, category and bill. They do not see who else consumed it, or what anyone else paid in. The owner can reduce this to totals by category.

### D17. Small groups are hidden in aggregates

Proposed · 2026-12-07

A breakdown over fewer than 3 people is merged into another one, or shown as "fewer than 3", so that an aggregate cannot reveal one person's amount.

### D18. Organizers do not see individual contributions by default

Proposed · 2026-12-07

Treasurers, owners and auditors see them, and the owner can let organizers see them too. This keeps sliding-scale giving private from most of the team.

---

## Backend and platform

### D19. One backend and one API for every client

Accepted · 2026-12-07

**Context.** Egre will have a web app and probably a mobile app. Receipts will go out by email, and later other tools, such as a WhatsApp assistant, may add expenses.

| Option | For | Against |
|---|---|---|
| **One HTTP API for every client** | One set of rules, permissions and tests. A new client is only a client | The API has to serve several screens' needs |
| A backend for each client (BFF) | Each screen gets exactly the shape it needs | The rules are copied, or a shared core is needed anyway. More to deploy |
| tRPC | End-to-end types with no build step | Every client must be TypeScript, and there is no contract for other languages, integrations or third parties |
| GraphQL | Clients choose their fields | A schema, resolvers and query-cost limits to maintain. Per-field permissions and caching are harder. More than one team needs |

**Chosen.** One JSON API over HTTP, versioned under `/v1` and described by OpenAPI 3.1. Every client uses it, including Egre's own apps.
- The route schemas are the one source of request types, response types and the OpenAPI document (D21).
- TypeScript clients get a typed client, and any other language can generate one.

**Cost.** A screen that needs data from several places calls several endpoints, or gets a purpose-built read endpoint. That is an extra endpoint, not a separate backend.

### D20. TypeScript for the backend

Accepted · 2026-12-07

**Context.** The language should suit three things:
- correct money code
- a typed API contract
- the libraries Egre needs: Postgres, OpenFGA, PDF output, spreadsheet parsing, the Claude and Jev SDKs

It also has to suit a small team that will write the web and mobile clients too.

| Option | For | Against |
|---|---|---|
| **TypeScript** | **The ledger core can run in the clients as well**: a split previewed offline rounds exactly as the server will. One language across server, web and mobile. Typed API contracts from zod schemas. SDKs for Claude, Jev and OpenFGA | Static types are erased at runtime, so input must be validated (zod does it). Less raw speed than Go or Rust, and Egre does not need it |
| Go | Fast, simple to deploy, strong concurrency. Good for money code with integer types | The ledger core is written twice, once for the server and once for the clients. Weaker generic types for a rich domain model. Jev has only community SDKs |
| Python (FastAPI) | The best libraries for PDF tables and data work. Typed APIs through Pydantic | Ledger logic is written twice. Typing is optional and weaker. Slower |
| Kotlin (Ktor or Spring) | A strong type system. The JVM's maturity | Heavier to run. Sharing code with a web client is awkward |
| Elixir (Phoenix) | Excellent for realtime and fault tolerance | A smaller ecosystem, few SDKs, and a hiring cost |
| Rust | Fastest and safest | Slow to write the product in. Too much for an API that serves people |

**Chosen.** TypeScript.

**The deciding reason** is that `packages/ledger` (splits, rounding, balances, projections, the Ledger export) runs unchanged on the server, in the web app and in the mobile app.

**What we give up.** The best PDF-table library is in Python. Statements that no parser reads go to Claude instead (D14). If that is not enough, a small Python service for extraction can be added behind the same interface without changing the language of the core.

### D21. Hono as the web framework

Superseded by D53 · 2026-12-07

**Context.** A TypeScript monolith. The framework should give typed handlers, validation and an OpenAPI document from one definition, and it should be easy to test.

| Option | For | Against |
|---|---|---|
| **Hono** | Built on web-standard `Request` and `Response`. Small and fast. `@hono/zod-openapi` defines each route once, and that definition validates input, types the handler and writes the OpenAPI document. A typed client (`hc`). Tests call `app.request()` with no server. Runs on Node, Bun, Deno and Workers, so the runtime stays open | A smaller ecosystem than Express. Express-only middleware such as Passport will not work, and we need none of it |
| Express 5 | The most widely known, with the most middleware. Version 5 handles rejected promises | Types are added separately, and nothing ties validation to types. OpenAPI needs extra libraries and glue. Handlers change `req` and `res` in place. Slower |
| Fastify | Fast and mature. Schema-based validation, OpenAPI from plugins, zod type providers. **The closest second** | Its plugin and encapsulation model takes learning. Node only |
| NestJS | Structure, dependency injection, many modules | Heavy for a small team. Decorators, reflection and more ceremony per endpoint |
| Elysia | Excellent types | Built for Bun, with a smaller community |

**Chosen.** Hono with `@hono/zod-openapi`, run on Node by `@hono/node-server`.

**Why over Express.** The route definition is also the validator, the type and the documentation, so they cannot drift apart. Express needs three libraries and glue code to get there.

**Why over Fastify.** Both would work. Hono's web-standard handlers are simpler to test, and its runtime portability keeps D22 open.

**Cost.** For anything Hono's middleware lacks (rate limiting, uploads), we pick from a smaller ecosystem or write a small middleware ourselves.

### D22. Node.js 24 LTS

Accepted · 2026-12-07

| Option | For | Against |
|---|---|---|
| **Node 24 LTS** | The most dependable home for Postgres drivers, job queues, OpenTelemetry and the SDKs we need. First-class on every host | Slower to start than Bun, which does not matter for a long-running server |
| Bun | Fast, and runs TypeScript and tests itself | Gaps in Node compatibility show up in less common libraries. Fewer production reports |
| Deno | Secure by default, with standard tooling | Not every npm package works |

**Chosen.** Node 24 LTS. Production runs code compiled by `tsc`, and development runs `tsx`. Hono keeps Bun open as a later option.

### D23. A modular monolith in a pnpm monorepo

Accepted · 2026-12-07

| Option | For | Against |
|---|---|---|
| **One service with clear modules** | One deploy. One transaction covers ledger writes and the permission outbox. Simple local development | Modules are kept apart by discipline, not by the network |
| Microservices (ledger, authz, imports, receipts) | Each scales and deploys on its own | Transactions across services. Far more operations work for a small team |
| Serverless functions | Nothing runs when idle | Cold starts and Postgres connection pooling. Long jobs such as bank imports do not fit |

**Chosen.** One service:

```
apps/api              the Hono service: routes, modules, jobs
packages/ledger       the ledger core: entries, splits, rounding, balances, projections,
                      Ledger export. Pure functions with no I/O, shared with the clients (D20)
packages/authz        the OpenFGA model, its tests and a typed client
packages/api-client   the typed client generated from the OpenAPI document
                      (with D53, HttpApiClient derives it from the shared API definition)
apps/web, apps/mobile later (Q1)
```

**Rules:**
- Modules (ledgers, members, entries, receipts, imports) use each other's TypeScript interfaces, never each other's tables.
- Background jobs run in the same codebase (D27). They can move to a second service built from the same image when load requires it.

### D24. PostgreSQL

Accepted · 2026-12-07

| Option | For | Against |
|---|---|---|
| **PostgreSQL** | Transactions. Constraint triggers checked at commit, so postings must sum to zero. Row locks for gap-free numbering. `bigint`, JSONB and materialized views. OpenFGA and the job queue can store their data in it too | A server to run, back up and upgrade, which a managed offering handles |
| SQLite or libSQL | Simple and embedded | Hard to share across service instances, with weaker locking under concurrent writes |
| MySQL | Mature | No constraint triggers deferred to commit, and weaker JSON |
| A document database | Flexible shapes | Double-entry needs transactions and constraints that span rows |

**Chosen.** PostgreSQL. At first, Egre's tables, OpenFGA's store and the job queue live in separate databases or schemas on one server.

### D25. Drizzle for data access

Superseded by D53 · 2026-12-07

| Option | For | Against |
|---|---|---|
| **Drizzle** with postgres.js | Close to SQL and fully typed, with the schema written in TypeScript. Migrations from `drizzle-kit`. Light | Fewer relation helpers than Prisma |
| Prisma | Polished, with good relation queries | Its own schema language and a code-generation step. Less control over the SQL, and deferred constraints and triggers need raw migrations anyway |
| Kysely | An excellent typed query builder. **The closest second** | No schema or migration tool of its own |
| Raw SQL | Full control | No types without extra tooling |

**Chosen.** Drizzle with the postgres.js driver.
- Migrations are SQL files kept in the repository.
- Triggers, deferred constraints and views are written by hand in those migrations.

### D26. Money is an integer number of minor units

Accepted · 2026-12-07

| Option | For | Against |
|---|---|---|
| **Integer minor units** (paise): `bigint` in Postgres, safe integers in TypeScript and JSON | Exact, fast and simple to sum. 2^53 paise is about ₹90 trillion, far beyond any ledger | Every amount must be checked to be a safe integer, and display needs formatting |
| `bigint` in TypeScript, strings in JSON | No size limit at all | `bigint` does not mix with `number`, and JSON needs custom handling everywhere |
| Decimal strings ("1234.50") | Readable | Arithmetic needs a decimal library, and formats are easy to mix up |
| Floating point | — | Never: 0.1 + 0.2 ≠ 0.3 |

**Chosen.** Integer minor units, with a currency on every posting.
- Postgres stores `bigint`, which Drizzle maps to `number`.
- The ledger package checks every amount with `Number.isSafeInteger`.
- The API sends amounts as JSON integers.

### D27. Background jobs with pg-boss

Accepted · 2026-12-07

**Jobs:**
- sending permission tuples from the outbox (D31)
- the steps of a bank import
- receipt and statement PDFs
- reminders and recurring expenses
- refreshing balances

| Option | For | Against |
|---|---|---|
| **pg-boss** | A queue in Postgres, so no new service. A job is queued in the same transaction as the data it is about. Retries, cron schedules, throttling and singleton jobs | Throughput is limited by Postgres, which is far above Egre's needs |
| Graphile Worker | Postgres-based, very fast, low latency through `LISTEN`/`NOTIFY`. **The closest second** | Fewer built-in features for throttling and singleton jobs |
| Inngest | Durable multi-step functions, good for long model pipelines | An outside service and a cost, and jobs cannot be queued in the same transaction as our data |
| BullMQ | Fast and mature | Needs Redis |
| Temporal | Strong durable workflows | Far more infrastructure than Egre needs |

**Chosen.** pg-boss, in its own schema. Jobs run in the API process at first.

**Revisit if** bank imports grow into long pipelines with many model calls, where durable steps would pay for themselves.

### D28. Hosting: a new Railway project

Accepted · 2026-12-07

| Option | For | Against |
|---|---|---|
| **Railway, in a project of its own** | Managed Postgres, a private network between services, buckets, infrastructure as code, deploys from GitHub. Little to operate. Already in use | Fewer regions and less control than a cloud provider. Costs grow with usage |
| Inside another product's Railway project | Postgres and OpenFGA could be shared | A problem in one product can reach the other, and their secrets mix |
| Fly.io, Render | Similar platforms | No gain over Railway for Egre |
| AWS (ECS and RDS) | Control and scale | Far more to operate |
| Vercel with Neon | Good for front ends | Serverless does not fit long jobs or a queue |

**Chosen.** A new Railway project named `egre`, in Singapore (`asia-southeast1`), which is close to users in India.

| Service | What it is |
|---|---|
| `api` | The Hono service, built from this repository |
| `Postgres` | Railway's managed Postgres, with backups turned on |
| `openfga` | OpenFGA on the private network only, with a preshared key and its own database in the same Postgres |
| Bucket | Bills, receipts and statements (D29) |
| `web` | Later |

**How:**
- The infrastructure is code, in `.railway/railway.ts`.
- GitHub Actions deploy `main`, using a `RAILWAY_TOKEN` secret stored in a GitHub environment named `production`.
- Pull requests can get Railway preview environments later.

**To do (needs the Railway account):**
1. Create the project.
2. Create a project token.
3. Add the token as the `production` environment's `RAILWAY_TOKEN`.

### D29. Files in an S3-compatible bucket

Accepted · 2026-12-07

Bills, generated receipts and uploaded statements are stored in Railway's bucket, through the S3 API, so that R2 or S3 can replace it by changing configuration.
- Statements are encrypted before they are stored, and deleted after the org's retention period.
- Clients upload and download through short-lived signed URLs.

### D30. Authentication with Better Auth

Superseded by D79 · 2026-12-07 · Revisited by D77 (Clerk later)

**Context.** Many participants join one event and rarely return, so a price per monthly active user adds up. Sign-in must work the same on the web and in a mobile app (D19). People need to be able to sign in with email and Google, and later with a phone number.

| Option | For | Against |
|---|---|---|
| **Better Auth** | An open-source TypeScript library that stores users and sessions in our Postgres, with a Drizzle adapter. Plugins for email OTP, magic links, passkeys, phone numbers and social sign-in, plus Expo support. No cost per user, and the users are ours | We run sign-in ourselves: email delivery, rate limits, abuse protection |
| Clerk | Hosted sign-in screens and SDKs for web and Expo. Sessions, verification and bot protection are done for us | Cost per monthly active user above the free tier, and the user data lives with a vendor |
| Supabase Auth | Mature and cheap | Brings a platform we do not otherwise use |
| Auth0 | Enterprise features | Expensive at consumer scale |
| Our own | — | Sign-in is easy to get wrong |

**Chosen (proposed).** Better Auth, with email OTP and Google first. Phone OTP comes later, through an Indian SMS provider registered under DLT.
- Every Egre table refers to our own user IDs.
- People who have no account (a participant added by name) are `people` rows with no user. They claim the row when they sign up.

**Revisit if** running sign-in ourselves costs more time than Clerk's price would cost money.

### D31. Permission tuples go through an outbox

Accepted · 2026-12-07

A database change that affects permissions also writes its tuples to an outbox table, in the same transaction. A pg-boss job then writes them to OpenFGA, with retries.

**Alternative.** Writing to OpenFGA during the request. If OpenFGA failed after the database committed, the two would disagree, and nothing would repair it.

**Cost.** A permission change takes effect a moment after the commit. For requests that change roles, the API waits for the outbox to drain before it answers, so the person who made the change sees it at once.

### D32. API conventions

Accepted · 2026-12-07 · The zod line is superseded by D59

- **IDs.** UUIDv7 for every row: ordered by time and friendly to indexes. Entries also carry their sequence number within the ledger (D3).
- **Idempotency.** Every write takes an `Idempotency-Key`. A client coming back online can retry, and a retried write returns the first result.
- **Errors.** Problem details (RFC 9457, `application/problem+json`), each with a stable `type`.
- **Lists.** Cursor pagination.
- **Dates.** Entry dates are calendar dates in the ledger's time zone. Timestamps are UTC, in ISO 8601.
- **Projections.** Responses are built for the viewer (summary, expenses or member detail), as [authz.md](authz.md) describes. No endpoint returns raw postings to someone who may not see them.
- **Validation.** Zod 4 schemas for every input and output.

### D33. Receipts and statements as PDFs with Typst

Proposed · 2026-12-07

**Context.** Receipts carry org branding and people's names, which may be in Indic scripts (Hindi, Kannada, Tamil). The PDFs must look right, be quick to make in bulk when an event closes, and use templates that each org can adjust.

| Option | For | Against |
|---|---|---|
| **Typst** | A typesetting language made for documents like these: fast, deterministic output with good typography. Shapes complex scripts. Templates are text files that take data as input. Runs as one small binary or through a Node binding | A template language the team has to learn |
| HTML to PDF in headless Chromium | Any CSS, and browsers shape every script | Heavy: hundreds of MB of memory per browser. Slow for bulk work. Page breaks are fiddly |
| React-PDF | Pure JavaScript, with React components as templates | Weak shaping for complex scripts. Layout is limited |
| PDFKit or pdf-lib | Low level, full control | Every layout drawn by hand |

**Chosen (proposed).** Typst templates, one set per receipt kind, with branding variables for each org. Making PDFs runs as a pg-boss job.

### D34. Tests

Superseded by D62 · 2026-12-07

- **Vitest** for everything.
- **Property tests** (fast-check) on the ledger package:
  - splits sum to the total
  - every entry balances
  - a reversal cancels its entry
  - a participant's export keeps the true balance of every account that is not a member account
- **Integration tests** against a real Postgres.
- **The Ledger export** is checked with `ledger` and `hledger` in CI.
- **`fga model test`** runs in CI on every change to the permission model.

### D35. Observability

Accepted · 2026-12-07 · The logging line is superseded by D58

- Structured JSON logs (pino), with no names, contact details or individual amounts.
- OpenTelemetry traces.
- Sentry for errors.

---

## Commands, audit and agents

### D36. Every write is a command

Accepted · 2026-12-07

**Context.** People, organizers, background jobs and agents will all change the books and the data around them. Every separate path that writes data is a place where a permission check or the audit trail can be forgotten. Egre also has to stay easy for an agent to use, and later to change (D45).

| Option | For | Against |
|---|---|---|
| Service functions called from the routes | Familiar and direct | Nothing makes a caller give an actor or write the audit trail. A second write path is easy to add by mistake |
| **A catalog of named commands, run by one `dispatch` function** | Validation, the permission check, the actor, the audit trail and idempotency happen in one place. HTTP routes, the MCP server (D44), jobs and tests all call the same commands. An agent can list the catalog and find what Egre can do | A small framework to maintain. A command is less direct than calling a function |
| Event sourcing for all state | A full history by construction | Projections, replays and versioned event schemas for every table. Too much for a small team, and the books are already an event log (D3) |
| A CQRS framework (NestJS CQRS and similar) | Structure | Brings in the kind of framework D21 rejected |

**Chosen.** Each write is a command:

```ts
defineCommand({
  name: "entry.record",
  doc: "Record an expense or income in an event's books.",
  input: RecordEntryInput,        // an Effect Schema (D59)
  effects: ["post"],              // D37
  run: async (input, ctx) => { ... },
});
```

`dispatch(name, input, actor)` does these steps, in this order:
1. Find the command and validate the input.
2. Check the permission in OpenFGA (D7).
3. Open a transaction and set the command context for the audit trigger (D40).
4. Run the command.
5. Write the command log row (D40).
6. Commit. Permission tuples go out through the outbox (D31).

**Rules:**
- No code writes to the database outside a command. Migrations and a manual fix are the only exceptions, and the audit trigger still records them (D40).
- Reads that clients and agents need are also commands, tagged `read`. They do not write the command log.
- HTTP routes stay shaped by resource and documented with OpenAPI (D19), and each route calls one command. In the first release, the catalog does not generate the routes.

**Cost.** Each new feature is written as commands. That is a small amount of extra structure per feature, and it buys the audit trail, the permission check and agent access with no further work.

### D37. Each command declares its effects

Accepted · 2026-12-07

Each command has one or more effect tags:

| Tag | Meaning |
|---|---|
| `read` | Writes nothing |
| `draft` | Changes data that is not the books: drafts, members, settings |
| `post` | Adds entries to the books |
| `admin` | Changes roles, invites or visibility |
| `external` | Talks to another service, such as email or an LLM |
| `spend` | Costs money, such as an LLM call |

**Used for:**
- Default rules for agents (D39).
- Searching the catalog.
- Later, approving safe agent calls without a prompt, and running `read` calls in parallel.

**Checks.** Tests run every `read` command in a read-only transaction. Only commands tagged `post` may insert entries.

**Cost.** A wrong tag misleads everything that reads it. The checks above catch the most dangerous mistakes.

### D38. Every write records its actor

Accepted · 2026-12-07

An actor is one of:
- **a user**, acting in the app;
- **an agent**, always together with the user it acts for;
- **the system**, with the name of the job.

The command log stores the actor, and each entry stores the command that created it.

**Alternative.** `created_by` and `updated_by` columns on each table. They lose the history of changes, and they cannot tell a person from an agent acting for that person.

### D39. Agents draft, people post

Accepted · 2026-12-07

An agent that acts for a person gets at most that person's permissions. It may run `read` and `draft` commands, but not `post` or `admin` commands. It records money by creating drafts, and a person approves them, the same way as bank rows (D9).

**Why.** In a money app, people trust the numbers that they or another person approved. Review also keeps an agent's mistakes out of the books.

**Cost.** More review work. Drafts can be approved in a batch. A later decision can relax this for each command, through the effect tags.

### D40. The audit trail has three layers and needs no code for each feature

Accepted · 2026-12-07

**Context.** People change things after the fact: amounts, who paid, who shared, who is a member. Egre must be able to show who changed what, when and why. No feature should have to write its own audit code, because a feature that forgets would leave a gap.

| Option | For | Against |
|---|---|---|
| `created_by` and `updated_by` columns only | Trivial | No history |
| **The books stay append-only, plus a command log and a row-change trigger** | Automatic for every command and every table. Links the intent (the command) to the exact change (the rows). Also records migrations and manual SQL | Two audit tables that grow. Row diffs need a readable view |
| Event sourcing for all state | Full history | As in D36: too much machinery |
| Temporal tables (history kept for each table) | Queries "as of" a time | Postgres has no built-in support, and the extension is not available on every host. Does not record who or why |
| The pgaudit extension | Logs every statement | Logs go to the server log, which the app cannot query, and carry no actor. A tool for database administrators, not for users |
| Hosted change capture (Bemi, Debezium) | Rich history | Another service, and logical replication to set up. Too much at this size |

**Chosen.** Three layers:

1. **The books.** Entries never change (D3). A change to a posted entry is a reversal plus a new entry, and the reversal must carry a reason.
2. **The command log.** One row for each write command, in the same transaction: command name, input, actor, the user an agent acts for, request id, idempotency key, the ids it touched, effects and time. This answers *who did what, and why*.
3. **Row changes.** One generic trigger function, attached to every table that can change (members, roles, invites, drafts, settings). It writes the table, the row id, the operation, the old and new row as JSON, the command id and the transaction id. `dispatch` runs `SET LOCAL egre.command_id = ...`, so the trigger knows the command. This answers *what exactly changed*. A change made outside a command has no command id and shows the database user, so it stands out.

**Exclusions.** Secret columns, such as invite token hashes, are left out of the row JSON by a column list for each table.

**Cost.** Storage, which is small at Egre's size. The app has to turn row diffs into sentences, such as "Meera changed the boat hire from ₹4,500 to ₹5,000 on 3 Jan: extra trip".

### D41. The audit tables can only grow

Accepted · 2026-12-07

The app's database role has `INSERT` and `SELECT` on the command log, row changes, entries and postings, and no `UPDATE` or `DELETE`. Migrations run as a separate owner role.

**Why.** A bug or a compromised app server cannot rewrite history.

**Later.** The hash chain (D10) adds one hash column to the command log and one to entries, with no other change.

**Cost.** A mistake in the audit trail is corrected by adding a row, never by editing one.

### D42. Every entry records its source

Accepted · 2026-12-07

Each entry has a `source` (`manual`, `spreadsheet`, `bank_import`, `close`, `agent_draft`) and a `source_ref`, such as a file and row number or a bank row fingerprint. It also records the command that created it (D38).

**Why.** Reconciling is tracing each number to its evidence. With a source on each entry, any balance leads back to the bank line, the spreadsheet cell or the person who typed it.

### D43. Shared statements are frozen

Accepted · 2026-12-07

When organizers share a statement or a reconciliation, Egre stores a snapshot of it: the data each viewer saw, and the last entry number it included. A later change shows as "changed since you saw it on 12 Jan", with the entries added since.

**Why.** Numbers that change silently after they were shared cause arguments. A snapshot lets anyone compare.

**Cost.** One snapshot row for each share, and a way to show the difference.

### D44. Agents reach Egre through MCP

Accepted · 2026-12-07

**Context.** An organizer should be able to ask Claude to do the work, such as "enter these 40 rows from the spreadsheet", before the UI covers it, and later from any MCP client.

| Option | For | Against |
|---|---|---|
| No agent access | Nothing to build | The organizer does every entry by hand |
| Agents call the REST API | Nothing new on the server | The agent must learn the API first, and nothing stops it from posting |
| **An MCP server over the command catalog** | The agent searches the catalog, reads each command's description, and calls commands as tools. It goes through `dispatch`, so permissions, D39 and the audit trail all apply | One more surface to sign in to and test |
| Agents write scripts that run in a sandbox (code mode) | Fewer round trips for large jobs | A sandbox (QuickJS) to build and secure. Not needed at this size |

**Chosen.** An MCP server with three kinds of tools: search the catalog, describe a command, and run a command. It signs in with OAuth as the person, and acts as an agent for them (D38). Sandboxed scripts come later, when a real job needs them.

### D45. How Egre changes itself

Accepted · 2026-12-07

**Context.** Agents should be able to change Egre later: its rules, its workflows and its code. Egre holds other people's money records, so a change that goes wrong affects everyone's books.

**Chosen.** Changes come in three tiers:

1. **Data.** Rules, templates and visibility settings are data, changed by commands. They take effect at once and are audited like any other write.
2. **Saved scripts (later).** A script built only from existing commands can be saved as a new command. It inherits the effects of the commands it calls. Scripts are versioned and need an admin's approval.
3. **Code.** An agent changes the code through the repository: a branch, tests, review, then a deploy. Code is never loaded into the running server.

**The core is never changed while the server runs:**
- postings sum to zero;
- entries never change;
- entry numbers have no gaps;
- every write is a command with an actor;
- every command checks permission;
- the audit tables only grow.

**Making the code easy for agents to change:**
- a `CLAUDE.md`;
- the command catalog as the map of what Egre does;
- property tests on the ledger;
- one way to do each thing.

**Alternative.** A runtime that changes its own code while it runs, as a live Lisp system such as compos does. That suits a local editor with one user. It is the wrong risk for a multi-user money app, where a bad change would reach every ledger at once.

---

## Roles and invites

### D46. Two roles in the first release: admin and participant

Accepted · 2026-12-07

| Role in the app | In the permission model (D7) | Can |
|---|---|---|
| **Owner** | `owner` | Everything an admin can. Change roles and visibility, and close the event. The creator of the event. Other admins cannot remove the owner |
| **Admin** | `organizer` and `treasurer` | Record money, approve drafts, reverse entries, manage members, send invites, see every member's detail |
| **Participant** | `participant` | See the summary and every expense (D16), and their own contributions and balance (D6) |

The permission model keeps its finer roles (auditor, and org roles), but the first release has no screens for them.

### D47. People exist before they sign up

Accepted · 2026-12-07 · Revisited by D81 (a member with an email is linked when that person signs in)

**Context.** When the books of an event that has already happened are entered, most participants have no account yet. Their payments and shares must still be recorded under their names.

**Chosen.** A member of an event is a record of its own: a display name, and optionally an email or phone. Its user is empty until someone claims it with an invite (D48). Entries name members, not users. When a member is claimed, everything recorded for that member becomes the person's history at once.

**Permission model.** A `member` type with a `user` relation. Entries, receipts and the participant role name `member#user`. A claim writes one tuple and rewrites nothing. The model and its tests are in [../authz/model.fga](../authz/model.fga).

**Cost.** Two records for the same person can appear by mistake. A `member.merge` command fixes that, and the audit trail records the merge.

### D48. Invite links

Accepted · 2026-12-07 · The sign-in method is narrowed by D52 · Revisited by D81 (a member added by email joins without a link)

| Link | For | Rules |
|---|---|---|
| **Member link** | One person, made from their member record | Opens sign-in, then claims that member. Can be claimed once. Expires after 30 days. Admins share it any way they like, such as on WhatsApp |
| **Admin invite** | A new admin | Bound to one email address. Single use. Expires after 7 days |
| **Open join link** | New participants of a future event | Anyone with the link joins as a new member. Off by default, and not used for a past retreat |

**For every link:**
- the token is 128 random bits, stored only as a SHA-256 hash, and shown once;
- an admin can revoke it;
- creating, revoking and claiming it are commands, so they are audited (D40).

**Sign-in is required to claim.** A link that shows a person's statement without sign-in is simpler, but anyone the link is forwarded to sees that person's contributions, and revoking it after it has been copied comes too late. Sign-in uses Better Auth (D30) with an email code or Google.

**Revisit if** sign-in keeps participants from looking at their statements.

### D50. Roles depend on context

Accepted · 2026-12-07

**Context.** The same person plays different parts in different places. Asha keeps the books of one retreat and only attends another. In one event, an organizer can also be a participant.

**Chosen.**
- **A user has no global role.** A user is an identity only: a name and a way to sign in. There is no `role` column on users.
- **A role is a relation between a user and one ledger or org**, stored in OpenFGA (D7). An org role reaches into the org's ledgers.
- **A user can hold several roles in one ledger.** An admin who attended is also a participant. The app shows the two separately: as a participant, Asha sees her own contributions and balance like anyone else; as an admin, she sees the books.
- **Every request happens in one context.** Each command names its ledger or org, and its permission check asks whether this user may do this action there.
- **Membership is per ledger.** A user has one member record in each ledger they belong to (D47). Org membership is separate.
- **The command log records the roles held at the time.** Each row stores the actor's roles in that ledger when the command ran. If Meera reversed an entry as admin and was later removed, the history still says "Meera (admin) reversed it".
- **Agents act in the same context.** An agent acting for Asha in one event has her roles in that event, limited by D39. In another event it has her roles there.

**Alternative.** One role for each user across the app (admin or user). It is simpler, but it cannot express "treasurer of one retreat, participant of another", which is the normal case.

**Cost.** The UI has to make the context visible: each event in the list shows the person's role there, and switching events switches what they can do.

### D51. Self-approval is allowed and flagged

Accepted · 2026-12-07

**Context.** An admin who paid for something is owed money by the event. The same admin can record or approve that entry. In a small team there is often no second admin.

| Option | For | Against |
|---|---|---|
| Allow it, with no record | No friction | Nothing shows that someone approved their own claim |
| **Allow it and flag it** | No friction, and the flag is visible to everyone who can see the entry | Relies on people looking at the flags |
| Require a second admin | Real separation of duties | Blocks events with one admin, and slows small teams |

**Chosen.** When an admin posts or approves an entry in which their own member has a posting, the entry and its command log row are flagged as **self-approved**. The flag shows on the entry and in the history, and admins can filter by it. Participants see it on the expense lines they can see (D16).

**Revisit when** an org asks for real separation of duties. The rule can become a setting for each ledger that requires a second admin.

### D52. First release signs in with a password

Accepted · 2026-12-07 · Narrows the sign-in part of D48 · Revisited by D79 (Clerk signs in; personal tokens stay)

**Context.** The first release serves one retreat of about 20 people. Email codes and Google sign-in need an email provider, domain setup and OAuth apps. That setup can wait.

**Chosen.**
- Email and password only, using Better Auth (D30) with only that method turned on. Better Auth stores password hashes and runs sessions, so Egre writes no password code of its own. Google and email codes are configuration changes later.
- **Claiming an invite sets the password.** A member link (D48) asks for an email and a new password, creates the account and claims the member in one step. An admin invite does the same, with its email fixed.
- **No email is sent.** To reset a password, an admin makes a reset link for that member and shares it the same way as an invite. Making it and using it are commands, so they are audited (D40).
- Passwords have at least 10 characters. Sign-in attempts are rate-limited.
- **Agents use personal tokens.** For the MCP server (D44), a person makes a token in the app. It is stored only as a hash, it can be revoked, and calls made with it run as an agent acting for that person (D38). OAuth for MCP comes later.

**Cost.** Password reset needs an admin. That is acceptable at this size and goes away when email sign-in arrives.

### D81. Members by email

Accepted · 2026-12-09 · Revisits D47 and D48

**Context.** Organizers want to track participants by email, even before those people have an account, and want each person to find the event when they sign in. A member could already carry an email (D47), but only an invite link (D48) linked a member to a person, and an organizer had to send each link by hand.

| Option | For | Against |
|---|---|---|
| Invite links only | Nothing to build. The person accepts | One link per person, sent by hand |
| Email each person an invite | The person accepts | Needs an email provider (D52, D77), and still a link to click |
| **Link a member to the person who signs in with its email** | No step for the organizer or the person | Trusts the organizer to type the right address. The person is not asked |

**Chosen.** The third.
- An organizer adds a member with an email (`member.add`), or sets, changes or clears the email of a member who has not joined (`member.update`). Emails are kept as typed and compared without case. Two members of one space cannot share an email: `Conflict`, and a unique index in Postgres.
- If someone has already signed in with that address, the member is theirs in the same command. Otherwise, at their first sign-in, every unclaimed member with their address is linked to them. Each link is a `member.link` command run as that person, so it is in the space's history (D40). `GET /api/me`, which the web app calls on every visit, does the same, so a member the person missed is linked at their next visit. With nothing to link, that costs one indexed query. Two first sign-ins at the same moment link once.
- A link gives what claiming a member's invite link gives, and no more: one tuple, `user:u user member:x` (D47). The person is a participant through that member.
- Only an address the sign-in provider verified links. Clerk gives Egre only a verified primary email (D79). A user that Better Auth made, who has not signed in with Clerk since, has an address no one verified, and nothing links to them until they do.
- A person who already has a member in the space is not linked to a second one (D50). The second member stays unclaimed, and nothing fails.
- A member who has joined keeps their email. The organizer cannot change it.
- Invite links stay: for members without an email, and for people who sign in with another address.

**Why it is safe enough.** Only the owner of an address can sign in with it, and Clerk checks that. The organizer can point a member at an address, but cannot take over the person's account or see anything of theirs outside the space. The person sees what any participant of the space sees, and what is recorded for their member (D6, D16). The organizer learns one thing: that someone with that address signed in, because the member shows "joined". For a small group whose organizers already hold the members' emails, that is accepted.

**Consent.** A person added by email sees the event in their list without being asked. Today they can only ignore it. They cannot leave the space or refuse the link, and no email tells them they were added (TD53, TD54).

**Cost.**
- A wrong address that belongs to someone who has signed in links the wrong person at once, and nothing undoes it: there is no command to unlink or remove a member (TD54).
- An organizer can learn whether an address has an Egre account.
- A person's address in Egre is the one they had at their first sign-in (TD46), so a member added with their newer address waits for an invite link.

**Revisit if** people object to being added without being asked, or an organizer links the wrong person.

### D82. Owners set roles from the People tab

Accepted · 2026-12-21

**Context.** Only the API and MCP could change a role (`role.grant`, `role.revoke`). The People tab showed no roles, so an owner could not make someone an admin from the app.

| Option | For | Against |
|---|---|---|
| The app calls `role.grant`, then `role.revoke` | No new command | Two commands. If the second fails, the person has two roles, or none. Two rows in the history for one change |
| **One command that sets the role** | One change is one command and one row in the history. The last-owner check sees the whole change | A new command |

**Chosen.** The second.
- `role.set` gives a member exactly one of owner, admin and participant. Owner removes admin, admin removes owner, and participant removes both. All of it goes to OpenFGA in one change. The member's own participant role is never touched.
- Only an owner may run it (`can_manage_roles`). Owner and admin need a member who has joined: `Conflict` for one who has not. Participant for such a member changes nothing.
- The last owner cannot step down: `Conflict`, with the same rule as `role.revoke` (D46).
- Setting the role a person has already changes nothing.
- `role.list` reads the role tuples a user holds on the space directly: each user, with their roles. It is a read, so whoever may see the members may see it. It does not show roles held through an org.
- The People tab shows "Owner" or "Admin" next to each member who has joined. An owner sees a picker on each joined member's row. A refusal shows in plain words under the picker.

**Cost.** `role.grant` and `role.revoke` stay for the API and MCP, so there are three ways to change a role.

**Revisit if** orgs give roles in spaces (an owner through an org is not listed), or a role needs a person who has not joined.

---

## First release

### D49. The first release reconciles one past retreat

Accepted · 2026-12-07

**Context.** A real retreat of about 20 people has already happened. Its money is in bank statements and a spreadsheet. The first release must let its organizers reconcile it and show each participant their part.

**In the first release:**
- An event's books (D2), in one default org (D4).
- Members, including members who have not signed up (D47).
- Roles that depend on the event (D50), invite links (D48) and password sign-in (D52).
- Self-approved entries are flagged (D51).
- Recording income (tickets, deposits, donations) and expenses, with who paid and which participants each expense covers.
- Reversals with a reason.
- Balances: custody, income, spending, and each member's balance.
- A participant view: the summary, the expenses and their own detail (D6).
- Frozen shared statements (D43).
- The Ledger export (D8).
- The audit trail and a history view (D40).
- The MCP server (D44).
- A plain organizer UI, and a read-only page for participants. The visual design comes later.

**Later:**
- Group features (splitting among friends, settling up, simplifying debts).
- Bank and spreadsheet import (D9, D14). Until then, admins enter the spreadsheet by hand, or Claude enters it through MCP as drafts that an admin approves (D39).
- The sliding-scale giving page (D5).
- PDF receipts (D33).
- The graph views and the Sankey view.
- Sandboxed agent scripts (D45).

**Why this order.** The core (D36 to D45) has to be right from the start, because changing it later touches every write. The features that use it can wait until someone needs them.

---

## Effect

These decisions use Effect 4 names, checked against the type definitions of `effect@4.2.1` and the Effect repository's `MIGRATION.md`, `migration/services.md`, `migration/error-handling.md`, `migration/schema.md` and `LLMS.md`.

### D53. The backend uses Effect 4, as an experiment

Accepted as an experiment · 2026-12-07 · Supersedes D21 and D25, and the zod part of D32

**Context.** Egre's backend is mostly a chain of steps that can fail: validate, check permission, lock, number the entry, write, record the audit trail, send tuples to OpenFGA. Plain TypeScript hides how each step can fail, passes dependencies by hand, and leaves retries, cancellation and tracing to each author. Effect makes failures, dependencies and resources part of the type of each function.

| Option | For | Against |
|---|---|---|
| Plain TypeScript with Hono, zod and Drizzle (D21, D25, D32) | Familiar to people and to LLMs. A large ecosystem | Errors are invisible in types. Retries, timeouts, cancellation and tracing are written by hand, differently each time |
| Effect only behind the posting service | Effect where it helps most | Every command that posts calls `runPromise` in its middle, which turns typed errors back into exceptions. Two styles meet in the wrong place |
| Effect from `dispatch` inward, Hono at the edge | Hono stays | Two schema libraries, or zod replaced anyway. Little gained from keeping Hono |
| **Effect throughout** | One model for errors, dependencies, resources, retries, tracing and schemas, from the HTTP edge to the database. HttpApi writes OpenAPI and a typed client from the same definitions. Effect also has an MCP server and an OTLP exporter | A steep learning curve. LLMs know Effect 3 better than Effect 4 (D60). Some modules are marked unstable |

**Chosen.** Effect throughout, with Effect 4.2:

| Concern | Module |
|---|---|
| Effects, services, layers, schedules | `effect` (`Effect`, `Context`, `Layer`, `Schedule`, `Config`): marked stable |
| Schemas | `effect/Schema`: mostly stable |
| HTTP API, OpenAPI 3.1, typed client | `effect/http-api` (`HttpApi`, `HttpApiBuilder`, `OpenApi`, `HttpApiClient`, `HttpApiScalar`) |
| HTTP server on Node, entry point | `@effect/platform-node` (`NodeRuntime.runMain`) |
| Postgres | `effect/sql` (`SqlClient`, `SqlSchema`, `Migrator`) with `@effect/sql-pg`. Plain SQL with typed results. Drizzle is not used |
| MCP server (D44) | `effect/ai` (`McpServer.layerHttp`, `McpServer.toolkit`) |
| Traces, logs and metrics export | `effect/observability` (`Otlp`) |
| Tests | `@effect/vitest` (`it.effect`), `effect/testing` (`TestClock`) |
| Sign-in (D30, D52) | Better Auth, mounted with `HttpEffect.fromWebHandler` |
| Durable jobs (D27) | pg-boss, wrapped in a service |

**Unstable modules.** `effect/http-api`, `effect/sql`, `effect/ai` and `effect/observability` are marked `@stability unstable`: a minor release may break them. So:
- `effect` and every `@effect/*` package are pinned to one exact version, as Effect versions them in lockstep;
- upgrades are a deliberate change of their own, with the full test suite;
- code that touches these modules stays in a few files: the HTTP edge, the database service, the MCP edge and the telemetry layer.

**The experiment.** The first piece of work is one thin slice through every layer:
1. Create an event.
2. Add a member who has not signed up.
3. Sign in with a password.
4. Record an expense.
5. Read the balances.
6. Read the history (command log and row changes).
7. Call one MCP tool.
8. Read the OpenAPI document.

Then review it against three questions:
- Is the code clear to a person who did not write it?
- Can Claude add a new command correctly from the template, without help?
- Did the unstable modules or the Better Auth adapter get in the way?

If the answer to any is a clear no, the backend goes back to D21, D25 and D32.

**What a retreat back costs.** The commands and the HTTP edge are rewritten. The ledger core (pure functions, D59), the SQL schema, triggers and grants (D40, D41), and the OpenFGA model do not depend on the Effect runtime.

### D54. Expected failures are typed; bugs are defects

Accepted · 2026-12-07

**Context.** With `try`/`catch`, nothing says how a function can fail, so callers forget cases or catch too much.

**Chosen.** Effect separates two kinds of failure, and Egre uses them like this:

**Expected failures** are part of normal use: someone can act on them. Each is a `Schema.TaggedError` class and appears in the error type of every function that can produce it:

| Error | When |
|---|---|
| `Unbalanced` | An entry's postings do not sum to zero |
| `PeriodClosed` | The entry's date is in a closed period, or the event is closed |
| `StaleVersion` | Someone changed the record since the client read it |
| `Forbidden` | The permission check said no |
| `NotFound` | The record does not exist, or the actor may not know it exists |
| `InviteExpired`, `InviteRevoked`, `InviteClaimed` | The invite link cannot be used |
| `IdempotencyConflict` | An idempotency key was reused with different input (D32) |
| `InvalidInput` | The input failed its schema |

**Defects** are bugs or broken invariants: a projection that does not balance after a posting, an unexpected database state. They are not in any type. They stop the request, are logged with their full cause, and go to Sentry.

**Rules:**
- Raise an expected failure with `return yield* new Unbalanced({ ... })`.
- Recover with `Effect.catchTag` or `Effect.catchTags`, naming the cases. `Effect.catch` (catch everything) is allowed only at the edges.
- Database errors: `SqlError` carries a reason. `SerializationError` and `DeadlockError` are retried (D57). `UniqueViolation` on an idempotency key becomes `IdempotencyConflict`. Every other database error becomes a defect with `Effect.orDie`, because no caller can act on it.
- **Stop at the first failure** when posting. **Collect all failures** when validating input, so the person sees every problem at once, and in batch actions such as approving drafts, where each draft gets its own result and the others go ahead.
- **At the edge**, each expected failure maps to one HTTP status and one problem `type` (RFC 9457, D32). The error classes are schemas, so HttpApi writes them into the OpenAPI document. A test checks that every error tag has a mapping. A defect becomes a 500 with no internal detail.

**Cost.** Every new failure needs a class and a mapping. That cost is the point: every way a command can fail is visible and handled.

### D55. Dependencies are services, provided by layers

Accepted · 2026-12-07

**Context.** Commands need the database, the clock, id generation, OpenFGA, the command log and the outbox. Passing these by hand is noisy. Importing them as module singletons makes tests hard and hides what each command touches.

**Chosen.**
- Each dependency is a `Context.Service` class with an id of the form `"egre/<module>/<Name>"`. The services are `Db`, `Books` (posts entries), `BooksReader`, `Authz` (OpenFGA), `CommandLog`, `Outbox`, `Ids` (UUIDv7), `Session` (the signed-in actor) and `Jobs` (pg-boss). The clock is Effect's built-in `Clock`.
- Each service has a primary layer named `layer`, and test layers named `layerTest` or similar. The Effect 3 names `Default` and `Live` are not used.
- Dependencies between layers are wired with `Layer.provide`. One application layer is composed in `main`.
- Code gets a service with `yield* Service`, not with `Service.use`, so the dependency shows in the type.
- Configuration is read with `Config`; secrets with `Config.redacted`, so they never appear in logs.

**Services are also capabilities (D37).** A command's effect tags decide which services `dispatch` gives it. Only a `post` command gets `Books`. A `read` command that tries to `yield* Books` does not compile, because `defineCommand` limits the services a command may require according to its tags. That makes "a read command cannot write" a type error, not only a test.

**Tests.** Unit tests replace services with test layers: an in-memory `Authz`, fixed `Ids`, and `TestClock` for dates and expiry. Integration tests use the real `Db` layer against Postgres (D34).

### D56. Concurrency is structured, and every resource is released

Accepted · 2026-12-07

**Context.** `Promise.all` stops waiting at the first failure but leaves the other promises running. Unclosed transactions and connections leak. A redeploy must not cut a write in half.

**Chosen.**
- No `Promise.all`. Parallel work uses `Effect.all` or `Effect.forEach` with an explicit `concurrency` number. When one fails, Effect interrupts the others.
- Work that calls another service (OpenFGA, later Jev and Claude) has a concurrency limit and a timeout (`Effect.timeout`).
- Resources are acquired in layers or with `Effect.acquireRelease`: the connection pool, transactions, the OpenFGA client and pg-boss. Their release always runs: on success, on failure and on interruption.
- Each HTTP request runs in its own fiber with a timeout. If the client disconnects, the fiber is interrupted and its transaction rolls back.
- The process starts with `NodeRuntime.runMain`. On `SIGTERM`, which Railway sends on each deploy, it interrupts the running fibers, runs every finalizer and then exits. A write either commits or rolls back.
- Workers inside the process, such as the outbox sender, run as fibers in the application scope. They stop when the application stops.
- **Entry numbers are put in order by Postgres, not by fibers.** There can be more than one server instance, so the transaction that posts an entry locks the ledger's row while it takes the next number.

### D57. Retries follow named policies

Accepted · 2026-12-07

**Context.** "Network failed, try again" needs answers to when, how many times, and for which errors. Ad-hoc loops answer them differently each time, and retrying the wrong error repeats a write or hides a bug.

**Chosen.** Every retry policy is defined once, by name, in one module, and built from `Schedule`:

| Policy | For | Schedule |
|---|---|---|
| `transientDb` | `SerializationError` and `DeadlockError` | `Schedule.exponential` from 20 ms, `Schedule.jittered`, at most 5 retries (`Schedule.recurs`). The whole transaction runs again, never one statement |
| `openFga` | The outbox sending tuples (D31) | Exponential from 200 ms, jittered, for up to about a minute. Then the job fails and pg-boss tries it again later |
| `externalApi` | Jev and Claude, later | Exponential with jitter, a few retries, each attempt with its own timeout |

**Rules:**
- Retry only errors that can succeed on a second try. `Effect.retry` takes a `while` predicate on the error tag. `Forbidden`, `Unbalanced`, `InvalidInput` and the other domain errors are never retried.
- A write that a client retries is safe because of its idempotency key (D32).
- **Durable schedules belong to pg-boss**: daily balance checks, invite expiry, anything that must survive a restart or run on one instance only. **In-process loops and retries belong to `Schedule`**, including `Schedule.cron` and `Schedule.spaced`.

### D58. Every command is traced, logged and measured

Accepted · 2026-12-07 · Supersedes the logging part of D35

**Context.** When something goes wrong in production, the trace of the failing request should show which command ran, which step failed and why, without adding logging by hand.

**Chosen.**
- **Spans.** Each command, and each service method that does I/O, is defined with `Effect.fn("<name>")`, which opens a span with that name. Commands are named after the command (`entry.record`), and service methods `Books.post`, `Authz.check`. Internal helpers use `Effect.fnUntraced`.
- **Span attributes** are the ledger id, the command name, the command id, the actor's kind and the outcome. Names, contact details and amounts are never attributes or log fields (D35).
- **Logs** use `Effect.log`, `Effect.logInfo` and `Effect.logError`. `dispatch` adds the command id and request id to every log line inside a command with `Effect.annotateLogs`. Production logs are JSON.
- **Metrics** from `Metric`:
  - a counter of commands, by name and outcome (success, error tag, or defect);
  - a histogram of command duration;
  - a gauge of outbox lag;
  - a counter of retries, by policy.
- **Export.** Traces, logs and metrics go out by OTLP from `effect/observability`. Sentry still receives defects. The vendor is chosen at deploy time.
- **The command log row stores its trace id** (D40), so an audit entry leads straight to the trace of the request that made it.

### D59. One schema defines each shape

Accepted · 2026-12-07 · Supersedes the zod part of D32

**Context.** The same shape (an entry, a command's input, an error) is checked at the HTTP edge, the MCP edge, the database and in tests. With separate validators at each layer, they drift apart.

**Chosen.** Effect Schema is the only schema library. A shared package defines each shape once:
- **Branded types:**
  - `Paise`: an integer number of minor units, kept apart from rupees (D26);
  - `LedgerId`, `MemberId`, `EntryId` and `CommandId`: UUIDv7 strings;
  - `AccountPath`.
- **Records**, such as entries, postings, members and invites, are `Schema.Class` classes.
- **Command inputs and outputs** are schemas. **Errors** are `Schema.TaggedError` classes (D54).

The same schemas are used:

| Where | How |
|---|---|
| HTTP requests and responses | HttpApi endpoints declare them. OpenAPI 3.1 and the typed client (`HttpApiClient`) come from them |
| MCP tools | Each tool's input schema comes from its command (D44) |
| Database rows | `SqlSchema` decodes each result. Postgres `bigint` arrives as a string and is decoded to `Paise` |
| The command log | Inputs are encoded with the command's schema before they are stored |
| Canonical serialization of an entry | The schema's encoded form, with a fixed key order (D3). A hash chain would hash it (D10) |
| Property tests | `effect/Arbitrary` generates valid entries and inputs from the same schemas (D34) |
| Clients | The web and mobile apps import the shared package (D20) |

**Data is decoded at every edge**: requests, database rows, job payloads, configuration. Inside those edges, types are trusted, and no layer checks a value again.

**The ledger core stays plain functions.** Splitting, rounding, balances, projections and the Ledger export are pure functions over these types, with no `Effect` in them. They have nothing to wait for and nothing that fails partway. Effect is for effects.

**Catalog and routes.** MCP tools are generated from the command catalog. HTTP endpoints are still declared by resource (D19, D36), but they reuse the command's schemas, so the two cannot drift.

### D60. How Effect code is written in Egre

Accepted · 2026-12-07 · The last rule is superseded by D64

**Context.** D45 depends on agents changing the code correctly. LLMs have seen far more Effect 3 than Effect 4, and many names changed. The house style must be strict, and wrong code should fail to compile or lint.

**Rules:**
- **Generators.** Inline code uses `Effect.gen` with `yield*`. Reusable functions use `Effect.fn("name")` (D58). Combinators are passed to `Effect.fn` as extra arguments, not with `.pipe`. A function that only wraps an `Effect.gen` is not written.
- **No promises in domain code.** No `async`, `await`, `try`, `catch` or `Promise.all` outside the few adapter files that wrap promise libraries (Better Auth, pg-boss, the OpenFGA SDK). Those files wrap each call with `Effect.tryPromise` and turn the failure into a typed error (D54). Lint rules enforce this.
- **Run effects only at the edge.** `NodeRuntime.runMain` starts the process. Adapters that a library calls with a promise use one `ManagedRuntime` built from the application layer. Tests use `it.effect`. No other code calls `Effect.runPromise` or `Effect.runSync`.
- **Effect 4 names only.**

  | Not allowed (Effect 3) | Use (Effect 4) |
  |---|---|
  | `Context.Tag`, `Effect.Tag`, `Effect.Service` | `Context.Service` |
  | `Effect.catchAll` | `Effect.catch` |
  | `Effect.catchAllCause` | `Effect.catchCause` |
  | `Effect.catchAllDefect` | `Effect.catchDefect` |
  | `@effect/schema` | `effect/Schema` |
  | `@effect/platform`'s HttpApi | `effect/http-api` |
  | `Default` and `Live` layers | `layer` and `layerTest` |

  A lint rule rejects the old names, so an agent that writes Effect 3 gets told at once.
- **References in the repository.** The repository keeps a copy of Effect's `LLMS.md` for the pinned version, and the migration notes. `CLAUDE.md` links them and shows one complete command as the template: its schema, errors, effects, service use and test.
- **Every command has a test** with `it.effect` that covers its success case and each expected error it declares.

**Cost.** Strict rules slow the first few commands down. After that, every command looks like the template, which is what makes the code easy for people and agents to change.

---

## Ledger core

### D61. The ledger core is written in-house

Accepted · 2026-12-07

**Context.** The ledger core holds the ledger maths:
- checking that an entry balances;
- splitting an amount with rounding;
- balances;
- the per-viewer projections (D6);
- the Ledger export.

The question is whether an existing library or service should do some of this.

| Option | For | Against |
|---|---|---|
| [Dinero.js](https://github.com/dinerojs/dinero.js) v2 for money and `allocate` | Stable since March 2026. A bigint mode. A tested `allocate` | With one currency (D13) and integer paise (D26), arithmetic is plain integer addition. Dinero wraps money in its own object (amount, currency, scale), which duplicates the `Paise` schema type (D59). Its `allocate` gives the remainder to the largest ratio first, which is not exactly our rounding rule |
| [medici](https://github.com/flash-oss/medici) | A double-entry library for Node | Works only with MongoDB |
| Open-source TypeScript and Postgres ledgers on GitHub | Good references for database checks, such as a deferred trigger that rejects unbalanced entries | Applications and demos, not libraries |
| A ledger service: TigerBeetle, Formance, Blnk | Built for high-volume money movement | Egre records money and does not move it (D12), at a small scale. A separate service splits one write across two systems, so the entry, the command log and the permission outbox could no longer commit in one Postgres transaction (D23, D31, D40) |
| A Ledger-format writer from npm | — | None exists. There are only parsers ([hledger-parser](https://www.npmjs.com/package/hledger-parser)) and a Beancount writer (ledger-ts) |
| **Write it in-house** | A few hundred lines of pure functions. We own the exact rounding rule, and the server and the clients run the same code. Every line is covered by property tests | We write and test the core ourselves |

**Chosen.** `packages/ledger` is written in-house as pure TypeScript functions over the schema types (D59), with no `Effect` in them:
- **Balance check.** Postings sum to zero. Postgres checks this as well, with a deferred constraint trigger, so a bug in the app cannot store an unbalanced entry.
- **Splitting.** Largest remainder, with a fixed tie-break by member order, so every client rounds the same way.
- **Balances and projections.** From postings, for the viewer's tier (D6).
- **Ledger export.** A small serializer, checked with the real `ledger` and `hledger` in CI (D34). `hledger-parser` adds a round-trip test.

**Built-ins and borrowed tests:**
- Amounts are shown with `Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" })`, which groups digits the Indian way (₹1,00,000). No library is needed.
- Dinero's `allocate` tests and the reference ledgers on GitHub are used as extra test cases where they match our rules.
- A Beancount export comes free later: `hledger` can print Beancount from our journal.

**Revisit if:**
- Egre gets several currencies with conversion, where scales and rates make Dinero worthwhile.
- Egre starts to move money, where a ledger service such as TigerBeetle or Formance fits.

---

## Testing

### D62. Test behaviour and invariants, not units

Accepted · 2026-12-07 · Supersedes D34

**Context.** Agents write much of Egre's code. A unit test written alongside the code it tests usually restates that code, and an agent can rewrite both together so that they agree. Such tests are expensive to keep and say little about whether Egre is correct. What matters is that the books stay right, that people see only what they may see, and that real stories work from start to finish.

| Option | For | Against |
|---|---|---|
| Many unit tests, fewer integration tests (the usual pyramid) | Fast, and failures point at one function | Tests restate the implementation. They break on every refactor and miss what happens between parts. Easy for an agent to game |
| End-to-end tests only | Test what users do | Slow, and they cover only the cases someone thought of |
| **Invariants, generated inputs and a few readable stories, all through the real entry points** | Each test states something that must be true for every input and every order of actions. Generated inputs find cases nobody wrote down. The real database and OpenFGA take part, so the guarantees are real | A reference model to maintain. Runs take longer than unit tests |
| Formal proofs only | The strongest guarantees | Too slow to start with. Proofs do not check the running code |

**Chosen.** Five layers, described in [testing.md](testing.md):

1. **Properties of the ledger core**: balance, splitting, reversal, balances and projections, plus a differential test against `hledger` as an independent implementation.
2. **Model-based tests of the whole system** (D63): random sequences of commands against the real system, compared with a small reference model after every step.
3. **Scenarios**: a few readable stories from start to finish, through the typed HTTP client and a real MCP client, with golden outputs checked by `hledger`.
4. **Faults, concurrency and time**: the model tests again, with failing services, parallel writers and a test clock.
5. **Database guards**: as the app's database role, try to break the invariants with raw SQL. Postgres must refuse.

Unit tests are written only where they are the cheapest way to pin something down, such as a parser edge case. They are not required.

**Still in place from D34.** `ledger` and `hledger` check the Ledger export, and `fga model test` checks the permission model.

### D63. A reference model is the executable specification

Accepted · 2026-12-07

**Context.** Hand-written examples cover the cases that someone thought of. Egre's hard bugs will come from orders of actions that nobody thought of: an invite claimed after a role change, a reversal of a reversal, two admins approving at once.

**Chosen.**
- **The model.** `spec/model` holds a small, pure, in-memory model of Egre: events, members, roles, invites, entries, drafts and shared statements. It uses the ledger core (D61) but no database, no OpenFGA and no Effect services. It must stay small enough to read in one sitting. It is the specification that the formal work of D67 starts from.
- **Commands.** Each Egre command has a model command with three parts: a generator for its input, a precondition on the model state (for example, only reverse an entry that exists), and a transition that updates the model and states the expected result, including the expected error.
- **The run.** fast-check's model-based testing (`fc.commands` with `fc.asyncModelRun`) generates sequences of commands. It runs each one against the model and against the real system, through `dispatch` with a real Postgres and a real OpenFGA.
- **After every step**, the test checks:
  - the system's result and state match the model;
  - every entry balances, and entry numbers have no gaps;
  - each write has one command log row, with its actor and the roles held at the time (D50);
  - self-approved entries are flagged (D51);
  - **permissions:** for a sample of actors, what each one can see and do through OpenFGA matches what the model says.
- **Failures shrink.** fast-check reduces a failing run to the shortest sequence that still fails, and prints it with its seed.
- **Failing seeds are kept.** Each one is saved in `spec/regressions` and replayed on every run from then on.
- **Coverage.** A check fails if the runs never reach a command, an expected error tag or a permission outcome.

**Why fast-check here.** Effect 4's own generators (`effect/Arbitrary`, `it.effect.prop`) work well for single values, and Egre uses them for the properties of layer 1. They have no model-based runner with preconditions and shrinking of command sequences, so the model tests use fast-check. Its async runner is called from inside `it.effect`, so the tests stay in Effect.

**Cost.** The model is a second, simpler implementation of Egre that must be kept in step. That is deliberate: two implementations that must agree catch bugs that one implementation and its own tests do not.

### D64. Every command arrives with its model command

Accepted · 2026-12-07 · Supersedes the last rule of D60

A change that adds or changes a command must also add or change:
- its model command: generator, precondition and transition (D63);
- the coverage list, so that the new command and each error tag it declares must be reached;
- a scenario, if the command changes a story that people follow.

The coverage check fails if any of these are missing. This replaces "every command has a unit test for its success case and each expected error" (D60): the model reaches every error under generated conditions instead of one hand-picked example.

### D65. How the tests run

Accepted · 2026-12-07 · The "Real services" line is superseded by D72

- **Runner.** `@effect/vitest`. Effect code is tested with `it.effect`. Properties over single values use `it.effect.prop` with generators from the D59 schemas, so test inputs always match the real types.
- **Real services.** Postgres and OpenFGA run in containers through Testcontainers, started once for a test file with `it.layer`.
- **Isolation.** Each test gets its own database, created from a migrated template database (`CREATE DATABASE ... TEMPLATE ...`), and its own OpenFGA store with the model written to it. Tests do not share state and can run in parallel.
- **Determinism.** Test layers replace `Ids` and `Clock` (`TestClock`). Every random run prints its seed and can be replayed.
- **Fault injection.** Test layers wrap `Authz`, `Outbox` and `Db`, and fail on purpose: OpenFGA unavailable, serialization conflicts, timeouts. The model tests run again under these layers and must reach the same final state (D56, D57).
- **Concurrency.** Many fibers post to one ledger at once, some with repeated idempotency keys. Entry numbers must have no gaps, and nothing may be posted twice.
- **Readable failures.** During tests, spans go to an in-memory exporter. A failing test prints the trace of the failing command: which command, which step and which error.
- **The public edges.** Scenarios call the API through the typed `HttpApiClient` and the MCP server through Effect's MCP client, the same way that clients and agents do.
- **CI.**
  - **Every pull request:** properties, a few hundred model runs, scenarios, golden files, database guards, `fga model test`, and the export checks with `ledger` and `hledger`.
  - **Nightly:** long model runs with new seeds, plus the fault and concurrency runs. A failing seed becomes a regression (D63).

### D66. Agents may add to the specification but not weaken it

Accepted · 2026-12-07

**Context.** D45 lets agents change Egre's code. If an agent can also change the tests that judge the code, a wrong change can make its own tests pass.

**Chosen.**
- The specification lives in `spec/`: the model, the properties, the scenarios, the database guards, the golden files and the regressions.
- An agent may add to `spec/`. A change that removes or weakens anything there needs a person's approval: a property, a check, a scenario step, a golden file or a regression seed. CODEOWNERS on `spec/` enforces this, and `CLAUDE.md` says it.
- A golden file changes only when a person accepts the new output.

**Cost.** Some changes wait for a review. That is the point: the specification is the contract that an agent cannot change quietly.

### D67. Formal methods come later, in order of payoff

Proposed · 2026-12-07

The reference model (D63) is the first draft of a formal specification. When the core is stable, formalize in this order:

1. **Quint**, with TLA+ semantics and a TypeScript-like syntax, for the concurrent protocols:
   - posting and entry numbering across several server instances;
   - the outbox to OpenFGA;
   - invite claim races;
   - idempotency.

   Quint can generate traces, and the model tests can replay them, which links the specification to the running code.
2. **Lean 4** for the accounting maths. Prove that largest-remainder splitting sums exactly and gives each share within one paisa of its exact value, that a reversal cancels its entry, and that projections keep the true balance of every account that is not a member account.
3. **Alloy**, maybe, for permission properties across every visibility policy. For example: no participant sees another participant's contributions unless the owner allowed it. `fga model test` checks only the cases that someone wrote down.

**Revisit** after the first release, or earlier if a concurrency bug shows that the model tests miss a class of errors.

### D72. Test containers start once per run

Accepted · 2026-12-08 · Supersedes the "Real services" line of D65

**Context.** Starting Postgres and OpenFGA once per test file cost seconds per file. The first harness also left a Postgres container behind that nothing removed.

**Chosen.** `spec/globalSetup.ts` starts one Postgres and one OpenFGA container for the whole run, builds the migrated template database once, and passes their addresses to the test files. Isolation is unchanged: each test still gets its own database and its own OpenFGA store (D65). Testcontainers' Ryuk removes the containers when the run ends. The OpenFGA image is pinned to an exact version.

**Cost.** A test file cannot pick a different Postgres or OpenFGA version.

---

## Scope

### D73. Egre stays about money; people and events form a shared core

Superseded by D75 · 2026-12-08

**Context.** We also want an alternative to Swapcard: an event app with an agenda, a directory of attendees, matchmaking, meeting booking, messages and check-in. The question is whether Egre should grow into that, or stay about money.

| Option | For | Against |
|---|---|---|
| Build the event app inside Egre's first release | One product, one sign-in | A large surface that does nothing for reconciling the retreat (D49). Money needs exact, audited books; an event app needs live updates, mobile polish and moderation. Each would slow the other |
| A separate product with its own people, roles and invites | Clean apart | Two copies of members, roles, invites and the audit trail, which then drift apart |
| **Egre stays about money. Events, members, roles, invites, the command catalog and the audit trail become a core that does not assume books, so an event app can be built on it later** | The first release stays small. The parts both products need are built once. Ticketing is the natural bridge: it creates the charges that Egre's books already record | The core needs a little care now so that it does not depend on the books |

**Chosen.** The third option.

- Until the retreat reconciles, the books are the only product module.
- A space (an event or a group) owns its members, roles and invites. Its books are a ledger that belongs to the space (D74). The work is planned in [plans/space-ledger-split.md](plans/space-ledger-split.md).
- Whether to build the event app is decided after the retreat, with real users.

**Cost.** One refactor before the core grows, while the code is still small.

### D74. A space owns people; a ledger owns money

Accepted · 2026-12-08

**Context.** Today a ledger holds both the people (members, roles, invites) and the books. An event app would need the people without the books (D73).

| Option | For | Against |
|---|---|---|
| Keep one ledger for both | No change | Every future feature for people depends on the books |
| Rename ledger to event and keep one table | Small change | A group of flatmates is not an event. The books and the people still cannot change apart |
| **A `space` owns members, the people roles and invites. A `ledger` belongs to one space and owns entries, postings, the money roles and visibility** | Each piece of state has one owner. An event app adds commands on spaces and never touches the books | Two ids where there was one. A posting's member must belong to the space of the posting's ledger, and the database must check that |

**Chosen** (proposed until a person agrees). The third option:

- **Space:** a table `spaces` (id, org, kind event or group, slug, name, status). Members and invites move from the ledger to the space.
- **Ledger:** the table `ledgers` keeps the books, the entry counter and the currency, with `space_id`. One ledger per space for now.
- **Roles:** owner, organizer and participant are relations on the space. Treasurer, auditor and the visibility settings stay on the ledger, and the ledger inherits owner, organizer and participant from its space. The app's three roles (D46) map as before: admin is organizer on the space plus treasurer on the ledger.
- **Commands:** `space.create` replaces `event.create` and creates the space and its ledger. Commands about people take a `spaceId`; commands about money take a `ledgerId`.
- **Name:** "space" is the working name in code. Screens say "event" or "group".

**Cost.** A refactor that touches every package and many tests. It is cheapest now, before the first release.

---

### D75. Egre is a platform for coordination; accounting is its first module

Accepted · 2026-12-08 · Supersedes D73

**Context.** Groups coordinate more than money: who is in, who does what, when things happen, what was decided, who paid. We also want an event app like Swapcard. D73 kept Egre to money and put people and events in a shared core. The better frame is the other way round: Egre is the coordination platform, and money is the first thing built on it.

| Option | For | Against |
|---|---|---|
| Egre is an accounting app (D73) | Narrow, clear | Each new need, such as an agenda or tasks, either bends the accounting app or becomes a second product with its own people, roles and audit trail |
| One large app with every feature in one codebase, no boundaries | Fast to start | Features reach into each other's tables. The books' guarantees get harder to keep as unrelated code grows around them |
| **A core for coordination, plus modules. Accounting is the first module** | The core is built once: spaces, people, roles, invites, commands, permissions, the audit trail and agent access. A module adds one capability and cannot weaken another module's guarantees. Agents can write a new module against a fixed contract (D45) | A module contract to design and keep. Some work moves to the boundary between the core and a module |

**Chosen.** The third option.

- **The core** owns spaces (D74), members, roles on spaces, invites, sign-in, the command catalog and `dispatch`, the permission outbox, the command log, row changes and MCP.
- **Modules** add commands, tables, permission relations, routes and tests through one contract (D76). The first is **accounting**: ledgers, entries, postings, balances, the Ledger export, and the treasurer and auditor roles.
- **Later modules** might be an event app (agenda, directory, meetings), registration and ticketing, tasks, and decisions. Each is decided when a real group needs it. The first release still only reconciles the retreat (D49).
- **Modules are first-party and compiled in.** Each lives in this repository and is reviewed like other code. Modules loaded at run time, or written by third parties, need sandboxing and a separate review. They are not planned.

**Cost.** The boundary has to be kept: the core must not depend on a module, and a module must not reach into another module's tables. D76 makes the boundary checkable.

### D76. The module contract

Accepted · 2026-12-08
Built · 2026-12-08: "spaces turn modules on". A space lists its modules in `space_modules`. `space.create` turns on the app's defaults (accounting) or the modules named, and `module.enable` turns one on later; each runs the module's `enable` command through nested dispatch, in the same transaction, with a log row that names its parent.

**Context.** A module must plug into every part of the core that a command touches: the catalog, the database, the permission model, the HTTP and MCP edges, and the tests. If each module wires itself in by hand, the wiring differs and the guarantees of the core (D36 to D41) can be skipped.

**Chosen.** A module is a package under `modules/<id>/` that exports one value:

```ts
interface EgreModule {
  readonly id: string                          // "accounting": a slug, also its Postgres schema
  readonly commands: ReadonlyArray<AnyCommand> // added to the catalog (D36)
  readonly migrations: URL                     // SQL files, run after the core's
  readonly authz: URL                          // an OpenFGA module file (schema 1.2)
  readonly api: ModuleApi                      // an HttpApiGroup and its handlers
  readonly layer: Layer<ModuleServices, never, CoreServices> // services its commands use
}
```

The app composes the core with a list of modules. The rules:

- **Dependencies point one way.** A module imports the core's packages, never another module. The core never imports a module. A test reads every `package.json` and fails on a wrong dependency (D69).
- **Commands.** Each module owns its nouns, such as `entry` and `ledger` for accounting. Composing the catalog fails at startup if two modules register the same name. The command log records each command's module.
- **Effect tags stay general (D37).** `post` means "appends to an insert-only record that a module keeps", which for accounting is the books. A module's own services, such as `Books`, are given only to its commands whose tags allow them.
- **Tables.** A module's tables live in a Postgres schema named after it, such as `accounting.entries`. Its migrations attach the core's audit trigger, the command check (D40) and insert-only grants (D41) to its tables. A module reads another module's data only through that module's commands.
- **Permissions.** A module's `.fga` file declares its types, such as `ledger`, and may extend core types, such as `extend type space` to add `treasurer`. `fga.mod` lists the core file and every module's file. A prototype showed that both `fga model test` and the model loader in `@egre/authz` accept this.
- **Spaces turn modules on.** A space lists its modules. Commands of a module that is off in a space fail with `Forbidden`. Accounting is on by default.
- **Calling another module.** A command may run another module's command through `dispatch`. That run is a nested command in the same transaction, with its own command id and log row (D40).
- **Tests.** A module brings its model commands (D64), its database guards and its scenarios. The model-based test runs the core with every module.

**Cost.** Everything in a module goes through the contract, even when a direct call would be shorter.

---

### D77. Keep sign-in minimal; move to Clerk later

Accepted · 2026-12-08 · Revisits D30 · Revisited by D79 (the move to Clerk)

**Context.** Better Auth (D30) means we run sign-in ourselves: email verification, delivery, abuse protection. None of that helps reconcile the first retreat (D49).

**Chosen.** Keep today's Better Auth email and password sign-in as it is, and do no more sign-in work on it: no email verification, no OTP, no Google. When real people outside the team sign in, move to Clerk.
- Every Egre table keeps referring to our own user ids, and the edge turns a session into our user (`Session`), so the move touches only the edge.
- Until then, no real invite is sent to an outside email (TD11).

**Revisit if** Clerk's price per monthly active user becomes a real cost (D30's reason).

### D78. AI import reads files with Gemini

Accepted · 2026-12-09 · Revisits the model choice in [bank-import.md](bank-import.md) · Revisited by D80 (spreadsheets go as text)

**Context.** AI import (D9) sends an uploaded PDF to a model and gets back rows for drafts (D39). It was built on Claude. The person chose Gemini.

**Chosen.** The `Extractor` service calls Gemini's `generateContent` REST API with plain `fetch`: the PDF inline, a JSON schema for the answer, `GEMINI_API_KEY`, and `GEMINI_MODEL` (default `gemini-2.5-flash` then; `gemini-4-hydrogen` since it read a test HDFC statement correctly in under 5 seconds). No SDK, so no new dependency.
- Uploaded files now go to Google. What D9 and bank-import.md say about masking before anything leaves Egre still holds, and is not built yet (TD39).
- The provider stays behind `Extractor`, so changing it again touches one file and its live test.

**Revisit if** extraction quality on the eval set (bank-import.md) is worse than another model's at a similar price.

### D79. Sign-in with Clerk

Accepted · 2026-12-09 · Revisits D30, D52 and D77

**Context.** People outside the team are about to sign in, which is when D77 said to move to Clerk. With Better Auth (D30) we ran email verification, delivery and abuse protection ourselves, and sign-up did not verify email at all (TD11). The person chose Clerk, and asked to keep it simple.

**Chosen.**
- People sign in with Clerk's own screens, `<SignIn/>` and `<UserButton/>` from `@clerk/react`: Google and email codes, as the Clerk app is set up. Clerk verifies emails, limits sign-in attempts and stops bots, so Egre keeps no passwords and no sign-in limit of its own. The password sign-in, the reset links and the sign-in limit of D52 go.
- The web app reads Clerk's publishable key at run time from `GET /api/config`, so one image serves any Clerk instance. Each API call sends Clerk's short-lived session token as `Authorization: Bearer <token>`.
- The API checks the token with `@clerk/backend`: the signature, the expiry, and that it was made for the app's own origin (`APP_URL`). `apps/api/src/Clerk.ts` is the only file that knows Clerk. The rest of the edge sees an Actor, as D77 asked.
- Egre keeps its own user ids (D30). A table links each Clerk user to an Egre user. At a Clerk user's first sign-in, Egre reads their verified primary email from Clerk. It links them to the Egre user with that email, or makes one. The commands read a user's email from Egre's users table (D48).
- Users that Better Auth made keep their ids, so their events and roles stay theirs. A migration copies them into the users table. Better Auth's own tables stay in the schema `auth`, unused (TD47).
- Personal tokens for agents (D52) stay, now Egre's own: `egre_` and 256 random bits, shown once, stored as a SHA-256 hash, and revoked by adding a row. A person makes, lists and revokes them in the app (`/api/tokens`).
- Tests do not need Clerk. With `EGRE_TEST_AUTH=1`, a stand-in signs anyone in by email through `POST /api/test/sign-in`, a route that exists only then. main refuses it with `NODE_ENV=production`, on Railway, or next to a live Clerk key.
- Where older decisions name Better Auth for sign-in (D48's claim, D53's table of modules), read Clerk.

**Cost.**
- A vendor holds the sign-in data, and charges per monthly active user above the free tier: D30's concern.
- Signing in needs Clerk to be up.
- A person's email in Egre is the one they had at their first sign-in (TD46).
- A Better Auth account made with someone else's email (TD11, now closed) goes to whoever verifies that email with Clerk. Only the team signed up with Better Auth, so the risk is small.

**Revisit if** Clerk's price per monthly active user becomes a real cost, or a mobile app (D19) needs sign-in that Clerk's Expo SDK cannot give.

### D80. Spreadsheet import

Accepted · 2026-12-09 · Revisits D78 (what is sent to Gemini)

**Context.** Indian banks such as HDFC export statements as `.xls`, and others as `.xlsx` or CSV. AI import (D9, D78) read PDFs only, so a treasurer had to print a spreadsheet to PDF first. Gemini does not take Excel files inline, and a printed spreadsheet loses columns and cuts long rows.

| Option | For | Against |
|---|---|---|
| **Turn the spreadsheet into CSV text on the server, and send the text** | Gemini reads exact cell values, not a picture of them. Text is far smaller than a PDF of it. Dates can be written in one unambiguous form first. The same text can feed a bank parser later (bank-import.md, Extract rows) | A library to read Excel, and its risks, on our server |
| Print it to PDF on the server and send the PDF | One path to Gemini | Needs a renderer (LibreOffice or a browser). Wide sheets are cut, and Gemini reads the numbers back from a picture |
| Upload it to Gemini's Files API as it is | No parsing on our side | Gemini's document understanding is for PDFs; spreadsheets are not a supported inline type. A second upload step, and the file stays at Google for a while |
| Ask people to save as CSV | Nothing to build for `.xls` | Every HDFC user would have to, and a CSV saved by Excel still varies by locale |

**Chosen.** Server-side conversion, then text to Gemini.
- `import.create` takes a PDF, an `.xlsx`, an `.xls` or a CSV file, by its first bytes and its name or media type, and records the file's kind on the import. A Word file, which is a zip or an OLE file as Excel's are, is refused by its name and type. The JSON upload, which agents use, takes a `filename` and a `contentType` as before.
- The import worker turns a spreadsheet into CSV text: each sheet with data under a `# Sheet: <name>` line, date cells as `YYYY-MM-DD`, and the values of CSV and HTML files left as written. The `Extractor` sends the text as a text part, said to be a spreadsheet export, with the same instructions, answer schema, retries and errors as a PDF.
- Bounds: at most 5 sheets with data, 5,000 rows and 400 KB of text, and an `.xlsx` whose parts would inflate past 100 MB is refused before it is inflated. A file over the bounds, or one that cannot be read, fails the import with words a person can act on, never with a defect.
- **SheetJS reads the files, from its own CDN** (`https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`, pinned with its hash in the lockfile). SheetJS stopped publishing to npm at 0.18.5, and that version has known vulnerabilities (prototype pollution and a regular expression denial of service), fixed in 0.20. Community copies on npm are not SheetJS's own. SheetJS reads the values a file saved: it never runs formulas and never follows external links, and Egre asks it not to parse formulas, HTML or macros either. It is the only library that reads both the old binary `.xls` and `.xlsx`.

**Cost.**
- A dependency that is not on npm: installing needs `cdn.sheetjs.com`, and `pnpm audit` does not cover it. Updates are by hand.
- Parsing an untrusted file on the server, in the API process (TD50). Old non-Unicode `.xls`, UTF-16 CSV and password-protected files are not read yet (TD51).
- Gemini writes at most about 32,000 tokens per answer, a few hundred rows: a statement near the row bound fails with "split it into smaller files", as a long PDF does.

**Revisit if** bank parsers (bank-import.md) read most statements without Gemini, or Gemini takes spreadsheets as they are.

### D83. A dark theme by default, and a review table for imports

Accepted · 2026-12-24

**Context.** The import review showed each draft as a large form card. A 55-row bank statement became an endless page, and a discarded row vanished. People asked for a friendlier Expenses tab and a dark app.

**Chosen.**
- The web app is dark by default, with a light theme a toggle in the header switches to. The choice stays in the browser. Every colour is a token in `apps/web/ui/style.css`; text colours pass 4.5:1. Clerk's screens take the same tokens. No new dependency.
- The Expenses tab shows one of three lists: Recorded, To review and Not event money, with a search over them.
- Drafts to review are a compact table, one row each. Checked rows get bulk edits (category, who paid, split), then "Accept N". A drawer edits one row and walks the list with Previous and Next. The keyboard works on the table: ↑/↓ or j/k, x, Enter, a.
- "Not event money" is `draft.discard`. Those rows stay visible in their own list, so nothing is discarded silently.

**Why.** A 55-row statement must be reviewable in minutes. Most rows need the same change, so bulk edits do the work once.

**Cost.** Bulk actions run one command per row, one after another: a long list takes a moment, and shows its progress.

## How agents build Egre

These decisions adopt the working practices of [pstack](https://github.com/cursor/plugins/tree/main/pstack), a set of agent skills from the Cursor plugins repository, where they fit Egre. pstack's own principles are named in brackets.

### D68. An unattended run states its exit condition and keeps a decision log

Accepted · 2026-12-07

**Context.** Agents build parts of Egre overnight, several at a time, while nobody watches. In the morning a person must be able to tell what was done, why, and whether it works, without reading every transcript. A run without a stated end either stops too early or drifts.

**Chosen.**

- Before the first step, the run writes its exit condition as something a command can check, such as "`pnpm typecheck` and `pnpm test` pass on the branch, and the Coorg scenario passes over HTTP". The run stops only when that holds, or at a real dead end, which it reports. It never weakens the condition to finish (pstack: autonomous run).
- The run keeps one decision log, `.audit/<run>.tsv`: one row per decision or checkpoint, with the columns `ts`, `phase`, `decision`, `why`, `evidence` and `result`. Evidence is a pointer: a commit, a `file:line`, a test command. The log is append-only, and a wrong row is corrected by a later row (pstack: show me your work). This is the same rule as the books (D11).
- The log of an unattended run is committed with the work, because the person reviewing needs it to trust the result.
- Work is cut into small units, each ending in a check, and the next unit starts only when the check passes (pstack: sequence work into verifiable units).

**Cost.** Writing the log takes a little time in each step.

### D69. A lesson becomes structure, not more text

Accepted · 2026-12-07

**Context.** The same mistake, made twice by agents, usually leads to another line in `CLAUDE.md`. Agents skim long instructions, so the line does not stop the third mistake.

**Chosen.** When a rule can be enforced, it is enforced, in this order of preference (pstack: encode lessons in structure):

1. **The design makes the mistake impossible.** Examples: Postgres refuses unbalanced and changed entries (D41); commands only get the services their effect tags allow (D37).
2. **Types, lint or CI catch it.** Examples: branded ids, the Effect language service, and a CI job that runs the type check, the tests and `fga model test` on every push.
3. **A test catches it.** Example: a test fails when a command in the catalog has no model command (D64).
4. **Only then a line in `CLAUDE.md`,** with an example of the mistake.

When the fix is structural, the instruction it replaces is removed.

**Cost.** Structural checks take longer to write than a sentence.

### D70. The lead fixes the shape; workers build to it

Accepted · 2026-12-07

**Context.** Several agents building at once is faster only if they do not collide. Two agents that each invent a shape for the same thing produce work that does not fit together.

**Chosen.**

- Before workers start, the lead agent writes the shared shapes: types, service signatures and module boundaries. It considers two shapes and picks the one where each piece of state has one owner and callers need to know least (pstack: architect, foundational thinking).
- Work is split along files and layers that do not overlap. Work that is tightly coupled goes to one worker. Where two workers would write the same thing, the target is split first.
- Shapes that a worker had to invent are moved to `packages/domain` by the lead, and their callers are moved in the same step. No old copy stays behind (pstack: migrate callers then delete legacy APIs).
- A fix round goes to a fresh worker, with the original brief, the earlier report and the branch.
- The lead reviews every diff and writes its own summary. A worker's report is a claim, not evidence.

**Cost.** Workers wait while the lead writes the shapes.

### D71. Done means proven on the real surface

Accepted · 2026-12-07

**Context.** "It compiles" and "the worker said the tests pass" are proxies. Egre's promises are about the running system: the books balance, people see only what they may, and a real story works.

**Chosen.**

- A slice is done when its checks pass against the real thing: the real Postgres and OpenFGA in tests (D65), and at least one scenario run over HTTP against a started server (pstack: prove it works).
- Before a slice is handed to a person, adversarial reviewers try to break it. A finding counts only if it comes with a command that shows the failure. Findings without a run are dropped (pstack: interrogate).
- A test is kept only if it would fail when the behaviour breaks and would pass when only the internals change. Tests check error tags, not messages (pstack: test behaviour, not implementation; see D62).

**Cost.** Each slice ends with a review round that can take as long as a worker.

---

## Open questions

- **Q1. Front end.** A mobile-first PWA, a native app with Expo, or web first? The backend does not depend on it (D19). It decides offline storage and where the shared ledger package must run.
- **Q4. Scale.** How many participants and entries does a large event have? The answer decides when list endpoints and graph views need extra work.
- **Q6. Legal receipts.** Must any receipt be a legal document, such as an 80G donation receipt or a GST invoice?
