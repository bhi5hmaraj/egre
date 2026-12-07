# Decisions

Each decision has a number that other documents refer to, and a status:

- **Accepted**: agreed, and the design follows it.
- **Proposed**: recommended, waiting for agreement.
- **Superseded**: replaced by a later decision, which it names.

A decision never changes in place. A new decision replaces it, and the old one stays as a record.

Each important decision gives its context, the options considered, what was chosen and why, and what the choice costs. Each option is judged on its merits for Egre, not on what another project happens to use. Smaller decisions take a few lines.

**Contents:** Product (D1 to D18), Backend and platform (D19 to D35), Open questions.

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

Accepted · 2026-12-07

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

Accepted · 2026-12-07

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

Proposed · 2026-12-07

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

Accepted · 2026-12-07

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

Accepted · 2026-12-07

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

Accepted · 2026-12-07

- Structured JSON logs (pino), with no names, contact details or individual amounts.
- OpenTelemetry traces.
- Sentry for errors.

---

## Open questions

- **Q1. Front end.** A mobile-first PWA, a native app with Expo, or web first? The backend does not depend on it (D19). It decides offline storage and where the shared ledger package must run.
- **Q4. Scale.** How many participants and entries does a large event have? The answer decides when list endpoints and graph views need extra work.
- **Q6. Legal receipts.** Must any receipt be a legal document, such as an 80G donation receipt or a GST invoice?
