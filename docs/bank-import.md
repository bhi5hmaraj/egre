# Bank statement import

A treasurer uploads a bank statement. Egre reads its rows, matches them to entries it already has, and proposes an entry for each new row: which account, which member, and which split. A person reviews every proposal, and only an approved row is posted (D9).

## What is built

A first version: AI import of one file at a time, a PDF or a spreadsheet (D80). Nothing posts without a person (D39).

1. **Upload.** An organizer or treasurer uploads a file (a bank statement, a receipt or an invoice) with **Import a file** on the event page, which opens the Import panel on the Expenses tab (the tab counts the drafts to review): `POST /v1/ledgers/{ledgerId}/imports`, as a multipart form (field `file`) or as JSON with the file in base64, its `filename` and its `contentType`. At most 10 MB. It runs `import.create`, which stores the file in `accounting.imports` with its kind and its SHA-256; the same file twice in one event is a `Conflict`. The file is not kept in the command log.
   - **Kinds of file.** A PDF, an Excel file (`.xlsx`, or the old `.xls`) or a CSV file. The kind comes from the file's first bytes and its name or media type (`fileKindOf` in `modules/accounting/src/importing.ts`). A PDF starts with `%PDF-`. An `.xlsx` is a zip and an `.xls` is an OLE file, but so are a `.docx` and a `.doc`, so these also need a spreadsheet name (`.xls`, `.xlsx`) or media type. Browsers often send an `.xls` with no media type or as `application/octet-stream`; the name is enough then. Some banks save HTML or tab-separated text as `.xls`: text with an `.xls` name is read too. Text with a `.csv` name or a CSV media type is a CSV file. Anything else is `InvalidInput`.
2. **Extraction, in the background.** `ImportWorker` (in the API process) polls `accounting.imports` for pending imports every 2 seconds, after the upload has committed. A spreadsheet is first turned into text (`modules/accounting/src/Spreadsheet.ts`, with SheetJS): each sheet with data becomes CSV under a `# Sheet: <name>` line. Blank rows and empty sheets are left out. Date cells become `YYYY-MM-DD`; the values of a CSV or HTML file stay as written, so `10/01/2026` is not guessed as January or October. SheetJS reads the values the file saved: it runs no formula and follows no link. At most 5 sheets with data, 5,000 rows and 400 KB of text; more fails the import with "This spreadsheet is too big: split it". A file SheetJS cannot read, or one with a password, fails the import with words that say what to do. The `Extractor` service then reads the file: its real layer sends it to Gemini (D78) with `GEMINI_API_KEY`: `generateContent` over plain HTTPS, a PDF inline or a spreadsheet's text as a text part, and a JSON schema for the answer (`responseJsonSchema`). The model is `GEMINI_MODEL`, by default `gemini-4-hydrogen`. A busy (429) or failing (5xx) Gemini is tried three times in all. Without the key the app starts, and each import fails with "AI import is not set up". Each row is a date, a description, an amount in paise, a direction (in or out), a counterparty, a category and a confidence from 0 to 1. Rows that do not decode are dropped and counted.
3. **Drafts.** `import.finish`, run as an agent for the uploader (`egre-import`), writes one draft per row in `accounting.drafts`, linked to the import, and marks the import `ready`; or marks it `failed` with a reason a person can read. Money out is suggested as a spend paid by the member whose name or handle the counterparty names, else the uploader, split equally among all members. Money in is suggested as a payment from the member the counterparty names (else nobody), received by the uploader.
4. **Review.** `GET /v1/ledgers/{ledgerId}/drafts?import=` lists drafts. `draft.edit` (`PATCH .../drafts/{draftId}`) changes the fields at the version read. `draft.accept` (`POST .../accept`) posts through the same path as `entry.record`, with `source = bank_import` and `source_ref = draft:<id>`, and links the draft's `entry_id`; it is a `post` command, so an agent can never accept, and accepting twice is a `Conflict`. `draft.discard` (`POST .../discard`) keeps the draft, marked rejected. Organizers and treasurers review (`can_approve_expense`).

The Expenses tab (D83) shows each import's status and how many of its rows are reviewed, then a table with a row per pending draft. Checked rows take a category, a payer or a split in bulk, then "Accept N". A drawer edits one row (date, description, amount, direction, payer, category or receiver, and the split) and walks the list. "Not event money" discards a draft; those rows stay listed. Rows with a confidence below 0.6 say "Check this".

For tests and the e2e server, `EGRE_TEST_EXTRACTOR=1` swaps in canned rows, for every kind of file; the app refuses to start with it when `NODE_ENV=production`.

Not built yet, from the plan below: bank parsers, the balance check, row fingerprints across overlapping statements, matching existing entries, rules, memory and Jev, masking account numbers, the eval set, and file retention. See TD37 to TD41, TD50 and TD51 in [tech-debt.md](tech-debt.md).

## The plan

### Steps

```mermaid
flowchart LR
  upload["Upload"] --> extract["Extract rows"] --> check["Check balances"] --> dedupe["Skip rows<br/>already imported"]
  dedupe --> match["Match existing<br/>entries"] --> categorize["Categorize"] --> review["Review"] --> post["Post entries"]
```

1. **Upload.** The treasurer picks the ledger account the statement belongs to (`Assets:Bank:<name>` or `Assets:Custody:<person>`) and uploads CSV, XLS, XLSX or PDF. For a password-protected PDF, Egre asks for the password, uses it once and keeps it nowhere.

2. **Extract rows.** Each row gets a date, a narration, an amount, a direction, a reference and the running balance.
   - A known bank format is read by a parser written for it, with no LLM.
   - Any other file is read by Gemini (D78) with structured output: one JSON object per row, against a fixed schema.

3. **Check balances.** The opening balance plus every row must equal the closing balance, and each row's running balance must follow from the one before. Most extraction errors break this check, so an extraction that fails it is shown to the treasurer and never posted silently.

4. **Skip rows already imported.** Each row has a fingerprint made from its account, date, amount and reference, or its normalized narration if it has no reference. Statements that overlap import each row once.

5. **Match existing entries.** A treasurer may already have recorded "Homestay ₹20,000" by hand. A row with the same amount, a date within a few days and a matching payee is linked to that entry instead of being added twice. Incoming UPI credits are matched to members by their UPI ID or name, from a map that grows as treasurers confirm matches.

6. **Categorize.** Categorizers run in order, and the first confident answer wins:
   1. **Rules** that the treasurer wrote: "narration contains SWIGGY → `Expenses:Food`".
   2. **Memory** of past decisions in this org: the same payee was categorized the same way three times.
   3. **Jev** (D14), TypeSafe AI's model for typed decisions. Egre asks it typed questions about the row: which entry kind, which account from the ledger's chart, which member if any. The possible answers are the ledger's own accounts and members, so every answer is a valid choice. Its confidence decides whether the row needs a closer look.
   4. **An LLM** (Gemini, D78) as a fallback for rows that Jev is not confident about, given the chart of accounts, the members, the event's dates and the nearest past decisions. It proposes the same fields with a one-line reason.

   Each categorizer implements one interface: it takes a row and the ledger's context, and returns a proposal or nothing. A new service is a new implementation.

7. **Review.** A table of rows with their proposals, sorted by confidence, lowest first. The treasurer can accept many rows at once and correct any of them. When a correction looks like a pattern, Egre offers a rule: "Always categorize KAVERI RAFTING as `Expenses:Activities`?"

8. **Post.** Each approved row becomes an entry with `source = bank_import` and a reference to its row. A row can also be marked "not ledger money", for a personal payment in a custody account.

### Models

**Categorizing** uses Jev through TypeSafe's TypeScript SDK (`@typesafe-ai/sdk`). Its published accuracy figures are mostly the company's own, so the eval set below measures it against the Gemini fallback before Jev becomes the default.

**Reading statements** that no parser knows, and the fallback categorizer, use Gemini (D78 replaced Claude here):


- **Model.** Gemini over its REST API, `gemini-4-hydrogen` by default (`GEMINI_MODEL`). The model is a setting, so a cheaper one can be measured against it on the eval set below.
- **Structured outputs** (`output_config.format` with a JSON schema) for both extraction and categorization, so every reply parses. Egre still validates every reply before using it.
- **PDFs** go in as document blocks. Large statements are split by page, and each part has to pass the balance check.
- **Spreadsheets** go in as CSV text, one block per sheet (D80). A file with no parser of its own still goes to Gemini this way.
- **Prompt caching** for the part of the prompt that stays the same: instructions, the chart of accounts and the members.
- **The Batches API** for backfills of many statements, at half the price, when nobody is waiting.
- **What is sent.** Account numbers, card numbers and phone numbers are masked before anything leaves Egre, whether to Jev or to Gemini. An org can turn the models off and use rules and memory only.

### Measuring it

An eval set of real statements with known correct rows and categories, collected with consent and anonymized, measures:

- **extraction**: the balance check pass rate, and row accuracy against the known rows
- **categorization**: the accuracy of the top proposal, and how often a confident proposal is wrong

A change of model or prompt ships only if it does not make these worse.

### Access

Organizers and treasurers import and review statements. Auditors can read imports. Uploaded files are stored encrypted, and the raw file is deleted after a retention period that the org sets, while the posted entries remain. See `bank_import` in [../modules/accounting/accounting.fga](../modules/accounting/accounting.fga).
