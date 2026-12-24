// The web app's main journeys, proven on the real surface (D71): Chromium
// clicks through the built app (apps/web/dist) that the real API process
// serves, on its own Postgres database and OpenFGA store (the scenarios'
// harness). Run with `pnpm test:e2e`, which builds the app first.
//
// Asha signs in (the API runs in test mode, so a plain form stands in for
// Clerk, D79), creates an event, adds three members, records a ₹3,000
// dinner split equally among herself, Ravi and Meera, sees that Ravi and
// Meera each owe ₹1,000, reverses it with a reason, and sees everyone
// settled. Then she imports a bank statement, edits a draft, accepts two
// and sees the balances move, and imports an Excel statement (D80). On the way: a validation error from the API in plain words, the
// history, the journal download, Ravi joining through an invite link, and
// Meera, whom Asha added with her email, finding the event in her list when
// she signs in (D81). Asha makes Meera an admin from the People tab, and
// cannot step down as the only owner (D82).
// Then she records three expenses in two categories and reads them in
// Insights; and a second event, seeded like the Coorg retreat through the
// API, shows the charts with real numbers. Last, Asha makes a token for an
// agent and revokes it.
//
// Screenshots go to EGRE_SCREENSHOT_DIR (default: <tmp>/egre-screens), at a
// phone's width and twice its pixel density.
import { statementPdf, statementWorkbook } from "@egre/accounting/testing"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { App, Scenario } from "../scenarios/harness.ts"

// Playwright and Chromium are on the machine, not dependencies of the repo
// (NODE_PATH, PLAYWRIGHT_BROWSERS_PATH). Its types are not installed either.
// biome-ignore lint: Playwright's API, untyped here
const { chromium } = createRequire(import.meta.url)("playwright") as { chromium: any }
// biome-ignore lint: Playwright's API, untyped here
type Page = any

const shots = process.env.EGRE_SCREENSHOT_DIR ?? join(tmpdir(), "egre-screens")
const phone = { viewport: { width: 420, height: 900 }, deviceScaleFactor: 2 }
const desktop = { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 }

// Waits until the text is on the page.
const see = (page: Page, text: string | RegExp) => page.getByText(text).filter({ visible: true }).first().waitFor({ timeout: 15_000 })

// Opens one of the event page's tabs.
const openTab = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Event sections" }).getByRole("link", { name: new RegExp(`^${name}`) }).click()

const balanceOf = (page: Page, name: string): Promise<string> =>
  page.locator(".balance-row", { hasText: name }).first().innerText()

// Signs in through test mode's form, which stands in for Clerk's.
const signIn = async (page: Page, name: string, email: string, then: string) => {
  await see(page, "Sign in (test mode)")
  await page.getByLabel("Your name").fill(name)
  await page.getByLabel("Email").fill(email)
  await page.getByRole("button", { name: "Sign in" }).click()
  await see(page, then)
}

// The page's session token, which the app keeps in this browser's storage
// in test mode.
const sessionOf = (page: Page): Promise<string> =>
  page.evaluate(() => (globalThis as unknown as { localStorage: { getItem: (key: string) => string } }).localStorage.getItem("egre.testSessionToken"))

const addMember = async (page: Page, displayName: string, handle?: string, email?: string) => {
  await openTab(page, "People")
  const form = page.getByRole("form", { name: "Add member" })
  await form.getByLabel("Name").fill(displayName)
  if (handle !== undefined) await form.getByLabel("Handle").fill(handle)
  if (email !== undefined) await form.getByLabel("Email (optional)").fill(email)
  await form.getByRole("button", { name: "Add member" }).click()
}

// Records an expense through the form: paid by one member, split equally
// among everyone.
const addExpense = async (page: Page, what: string, rupees: string, paidBy: string, category: string) => {
  await page.getByRole("button", { name: "Add an expense" }).click()
  const form = page.getByRole("form", { name: "Add an expense" })
  await form.getByLabel("What was it?").fill(what)
  await form.getByLabel("Amount (₹)").fill(rupees)
  await form.getByLabel("Paid by").selectOption({ label: paidBy })
  await form.getByLabel("Category").selectOption(category)
  await form.getByRole("button", { name: "Save expense" }).click()
  await form.waitFor({ state: "detached" })
  await openTab(page, "Expenses")
  await page.locator("li.entry", { hasText: what }).first().waitFor()
}

const insights = (page: Page) => page.locator("section[aria-label=Insights]")
const tile = (page: Page, label: string): Promise<string> =>
  insights(page).locator(`.viz-tile[aria-label="${label}"] .viz-tile-value`).innerText()
// The labels of a chart's bars, in order.
const barLabels = (page: Page, chart: string): Promise<Array<string>> =>
  insights(page).locator(`svg[data-chart=${chart}] g.viz-row`).evaluateAll((rows: Array<any>) =>
    rows.map((row) => row.getAttribute("data-label") ?? ""))
const barText = (page: Page, chart: string, label: string): Promise<string | null> =>
  insights(page).locator(`svg[data-chart=${chart}] g.viz-row[data-label="${label}"]`).textContent()

// A Coorg-like event, made through the API with the page's session token: ten
// people, tickets, payments into the bank, a sponsor, five kinds of spending
// over four days, money two people fronted, and a typo reversed. Returns
// the event's id.
const seedRetreat = async (page: Page, origin: string): Promise<string> => {
  const authorization = `Bearer ${await sessionOf(page)}`
  const call = async (path: string, body: unknown) => {
    const response = await page.request.post(`${origin}${path}`, {
      data: body,
      headers: { authorization, "idempotency-key": randomUUID() },
    })
    if (!response.ok()) throw new Error(`POST ${path}: ${response.status()} ${await response.text()}`)
    return response.json()
  }
  const created = await call("/v1/spaces", {
    kind: "event",
    slug: "coorg-2026",
    name: "Coorg retreat 2026",
    handle: "asha",
    displayName: "Asha Rao",
  })
  const spaceId: string = created.space.id
  const ledgerId: string = created.modules.accounting.id
  const people: Record<string, { id: string; handle: string }> = { asha: { id: created.member.id, handle: "asha" } }
  const names = ["Kiran", "Ravi", "Meera", "Priya", "Arjun", "Divya", "Rahul", "Kavya", "Manoj"]
  for (const name of names) {
    const handle = name.toLowerCase()
    const member = await call(`/v1/spaces/${spaceId}/members`, { handle, displayName: name, email: null })
    people[handle] = { id: member.id, handle }
  }
  const at = (date: string, payee: string, memo = "") => ({ date, payee, memo, source: "manual", sourceRef: null })
  const hdfc = { _tag: "Bank", name: "hdfc" }
  const fronted = (handle: string) => ({ _tag: "Fronted", member: people[handle] })
  const record = (form: object) => call(`/v1/ledgers/${ledgerId}/entries`, { form })
  const spend = (date: string, payee: string, rupees: number, category: string, paidBy: object) =>
    record({ _tag: "spend", ...at(date, payee), amount: rupees * 100, category, subcategory: null, paidBy })

  // Tickets: ₹12,000, or ₹8,000 for the two students.
  await record({
    _tag: "charge",
    ...at("2026-01-05", "Coorg retreat tickets"),
    lines: Object.keys(people).map((h) => ({ member: people[h], amount: (["kavya", "manoj"].includes(h) ? 8_000 : 12_000) * 100 })),
  })
  // Payments into the bank. Kiran pays nothing in; Ravi pays ₹3,000 too
  // much; Manoj pays part.
  const paid: Array<[string, string, number]> = [
    ["asha", "2026-01-06", 12_000], ["meera", "2026-01-07", 12_000], ["priya", "2026-01-08", 12_000],
    ["arjun", "2026-01-08", 12_000], ["divya", "2026-01-09", 12_000], ["rahul", "2026-01-10", 12_000],
    ["kavya", "2026-01-18", 8_000], ["ravi", "2026-01-19", 15_000], ["manoj", "2026-01-22", 5_000],
  ]
  for (const [handle, date, rupees] of paid) {
    await record({ _tag: "payment", ...at(date, handle), member: people[handle], amount: rupees * 100, receivedBy: hdfc })
  }
  await record({ _tag: "donation", ...at("2026-01-20", "Sahyadri Coffee Co.", "Sponsorship"), amount: 20_000_00, receivedBy: hdfc, income: "Sponsorship" })
  // The retreat, 13 to 16 February.
  await spend("2026-02-13", "Misty Hills Homestay", 75_000, "Accommodation", hdfc)
  await spend("2026-02-13", "Coorg Travels", 11_000, "Transport", fronted("asha"))
  await spend("2026-02-14", "Madikeri market", 6_500, "Food", fronted("kiran"))
  await spend("2026-02-14", "Stationery and first aid", 2_800, "Supplies", hdfc)
  const typo = await spend("2026-02-15", "Honey Valley Estate", 45_000, "Activities", hdfc)
  await call(`/v1/ledgers/${ledgerId}/entries/${typo.id}/reversal`, { reason: "Typed ₹45,000 for ₹4,500" })
  await spend("2026-02-15", "Honey Valley Estate", 4_500, "Activities", hdfc)
  await spend("2026-02-16", "Kodava Kitchen", 24_000, "Food", hdfc)
  await record({ _tag: "reimbursement", ...at("2026-02-20", "Kiran", "Groceries"), member: people.kiran, amount: 6_500_00, paidFrom: hdfc })
  return spaceId
}

const walk = async (origin: string) => {
  mkdirSync(shots, { recursive: true })
  const browser = await chromium.launch()
  try {
    const asha = await (await browser.newContext(phone)).newPage()
    const browserErrors: Array<string> = []
    asha.on("pageerror", (error: Error) => browserErrors.push(error.message))

    // 1. Sign in.
    await asha.goto(origin)
    await signIn(asha, "Asha Rao", "asha@example.com", "My events")
    await see(asha, "Nothing yet")

    // 2. Create an event: one call opens its books.
    await asha.getByRole("button", { name: "New event or group" }).click()
    await asha.getByLabel("Name").fill("Coorg retreat")
    await asha.getByRole("button", { name: "Create" }).click()
    await asha.getByRole("heading", { name: /Coorg retreat/ }).waitFor()
    await see(asha, "Everyone is settled up.")
    // A new event: the tiles at zero, and no charts yet.
    await openTab(asha, "Insights")
    await see(asha, "Nothing recorded yet.")
    assert.strictEqual(await tile(asha, "Spent"), "₹0")
    await insights(asha).screenshot({ path: join(shots, "insights-empty.png") })

    // 3. Members: three people join Asha. A bad handle is refused by the
    // API, and the error reads as words, not a schema.
    await addMember(asha, "Dev", "Dev!")
    await see(asha, "A handle is lowercase letters, digits and dashes")
    await addMember(asha, "Dev", "dev")
    await see(asha, "@dev")
    await addMember(asha, "Ravi Kumar", "ravi")
    await see(asha, "@ravi")
    // Meera is added with her email: she has no account yet, and joins when
    // she signs in with it (D81).
    await addMember(asha, "Meera", "meera", "meera@example.com")
    await see(asha, "@meera")
    const members = await asha.locator("section[aria-label=Members] li.member").count()
    assert.strictEqual(members, 4)
    const meerasRow = asha.locator("li.member", { hasText: "Meera" })
    assert.include(await meerasRow.innerText(), "meera@example.com")
    assert.include(await meerasRow.innerText(), "joins on sign-in")

    // The events list, with the new event in it.
    await asha.getByRole("link", { name: "My events" }).click()
    await see(asha, "Coorg retreat")
    assert.include(await asha.locator(".list-link").first().innerText(), "you own it")
    await asha.screenshot({ path: join(shots, "1-events-list.png"), fullPage: true })
    await asha.locator(".list-link", { hasText: "Coorg retreat" }).click()
    // The event opens on its Balances tab.
    await see(asha, "Everyone is settled up.")
    await asha.screenshot({ path: join(shots, "2-event-page.png"), fullPage: true })

    // 4. Record ₹3,000 paid by Asha, split equally among Asha, Ravi and
    // Meera (Dev was not at dinner).
    await asha.getByRole("button", { name: "Add an expense" }).click()
    const form = asha.getByRole("form", { name: "Add an expense" })
    await form.getByLabel("What was it?").fill("Dinner at Rasoi")
    await form.getByLabel("Amount (₹)").fill("3000")
    assert.strictEqual(await form.getByLabel("Paid by").inputValue(), await form.locator("option", { hasText: "Asha Rao" }).getAttribute("value"))
    await form.getByRole("checkbox", { name: /^Dev/ }).uncheck()
    await see(asha, "about ₹1,000.00")
    // Exact amounts must add up before anything is sent.
    await form.getByLabel("Exact amounts").check()
    await form.getByLabel("Share of Ravi Kumar").fill("1000")
    await see(asha, "₹2,000.00 left to share.")
    await form.getByLabel("Equally").check()
    await asha.screenshot({ path: join(shots, "3-record-expense.png"), fullPage: true })
    await form.getByRole("button", { name: "Save expense" }).click()

    // 5. Balances: Ravi and Meera each owe ₹1,000; Asha is owed ₹2,000.
    await see(asha, "Ravi Kumar pays Asha Rao")
    assert.match(await balanceOf(asha, "Ravi Kumar"), /owes ₹1,000\.00/)
    assert.match(await balanceOf(asha, "Meera"), /owes ₹1,000\.00/)
    assert.match(await balanceOf(asha, "Asha Rao"), /is owed ₹2,000\.00/)
    assert.match(await balanceOf(asha, "Dev"), /settled up/)
    await asha.screenshot({ path: join(shots, "4-balances.png"), fullPage: true })
    await openTab(asha, "Expenses")
    await see(asha, "Dinner at Rasoi")

    // Reverse it, with a reason: everyone is back at zero.
    await asha.locator("li.entry", { hasText: "Dinner at Rasoi" }).getByRole("button", { name: "Reverse" }).click()
    const reverse = asha.getByRole("form", { name: "Reverse entry" })
    await reverse.getByLabel("Why reverse it?").fill("Entered by mistake")
    await reverse.getByRole("button", { name: "Reverse" }).click()
    await see(asha, /reverses #1: Entered by mistake/)
    await openTab(asha, "Balances")
    await see(asha, "Everyone is settled up.")
    for (const name of ["Asha Rao", "Ravi Kumar", "Meera", "Dev"]) {
      assert.match(await balanceOf(asha, name), /settled up/, name)
    }
    await asha.screenshot({ path: join(shots, "5-reversed.png"), fullPage: true })

    // 6. History and the journal.
    await openTab(asha, "History")
    await see(asha, "Asha Rao recorded Dinner at Rasoi, ₹3,000.00")
    await see(asha, "Asha Rao reversed an entry: Entered by mistake")
    const [download] = await Promise.all([
      asha.waitForEvent("download"),
      asha.getByRole("link", { name: "Download journal" }).click(),
    ])
    const journal = readFileSync(await download.path(), "utf8")
    assert.include(journal, "Dinner at Rasoi")
    Scenario.hledgerCheck(journal)

    // 7. Insights: three expenses in two categories. The reversed dinner
    // leaves no trace in the numbers.
    await addExpense(asha, "Groceries", "1200", "Asha Rao", "Food")
    await addExpense(asha, "Lunch", "600", "Ravi Kumar", "Food")
    await addExpense(asha, "Taxi", "900", "Meera", "Travel")
    await openTab(asha, "Insights")
    await insights(asha).scrollIntoViewIfNeeded()
    await insights(asha).locator("svg[data-chart=categories]").waitFor()
    await asha.waitForFunction(`document.querySelector('.viz-tile[aria-label="Spent"] .viz-tile-value')?.textContent === "₹2,700"`)
    assert.strictEqual(await tile(asha, "Collected"), "₹2,700")
    assert.strictEqual(await tile(asha, "Spent"), "₹2,700")
    assert.strictEqual(await tile(asha, "Left"), "₹0")
    assert.strictEqual(await tile(asha, "People"), "4")
    // Spending by category, largest first, each bar with its amount.
    assert.deepStrictEqual(await barLabels(asha, "categories"), ["Food", "Travel"])
    assert.include(await barText(asha, "categories", "Food"), "₹1,800")
    assert.include(await barText(asha, "categories", "Travel"), "₹900")
    assert.strictEqual(await insights(asha).locator("svg[data-chart=categories] path.viz-mark").count(), 2)
    // Over time: all three today, one column.
    assert.strictEqual(await insights(asha).locator("svg[data-chart=over-time] path.viz-mark").count(), 1)
    // Each share is ₹675: Asha paid ₹1,200 and Meera ₹900, so they are owed;
    // Ravi paid ₹600 and Dev nothing, so they owe. Most owed first.
    assert.deepStrictEqual(await barLabels(asha, "members"), ["Asha Rao", "Meera", "Ravi Kumar", "Dev"])
    assert.include(await barText(asha, "members", "Asha Rao"), "₹525")
    assert.include(await barText(asha, "members", "Dev"), "₹675")
    // Hover a bar: its tooltip gives the exact amount.
    await insights(asha).locator('svg[data-chart=categories] g.viz-row[data-label="Food"]').hover()
    await see(asha, "67% of spending")
    await insights(asha).screenshot({ path: join(shots, "insights-three-expenses.png") })

    // 7b. Import a bank statement (D9, D39). The e2e server reads it with the
    // test extractor (EGRE_TEST_EXTRACTOR=1): three rows, the third unsure,
    // and one it skips. Asha makes Ravi the payer of the dinner and accepts
    // it, accepts the homestay as checked, and discards the bus.
    const statement = join(shots, "hdfc-january.pdf")
    writeFileSync(statement, statementPdf())
    await asha.getByRole("button", { name: "Import a file" }).click()
    const panel = asha.locator("section[aria-label=Import]")
    await panel.getByLabel("File to import").setInputFiles(statement)
    await panel.getByRole("button", { name: "Upload" }).click()
    await see(asha, "3 rows, 1 skipped; 3 to review")
    const draft = (description: string) => panel.locator(`li.draft[aria-label="Draft ${description}"]`)
    assert.strictEqual(await panel.locator("li.draft").count(), 3)
    assert.strictEqual(await panel.locator("li.draft.unsure").count(), 1)
    assert.strictEqual(await draft("Bus tickets").locator(".tag.warn").innerText(), "Check this")
    // The Expenses tab counts the drafts to review.
    assert.strictEqual(await asha.locator("nav.tabs .badge").innerText(), "3")
    await asha.screenshot({ path: join(shots, "6-import-drafts.png"), fullPage: true })
    // Nothing is recorded yet: Asha is still owed ₹525 from step 7.
    await openTab(asha, "Balances")
    assert.match(await balanceOf(asha, "Asha Rao"), /is owed ₹525\.00/)
    await openTab(asha, "Expenses")

    await draft("Dinner at Rasoi").getByLabel("Payer").selectOption({ label: "Ravi Kumar" })
    await draft("Dinner at Rasoi").getByRole("button", { name: "Accept" }).click()
    await see(asha, "2 to review")
    await draft("Homestay advance").getByRole("checkbox", { name: "Check Homestay advance" }).check()
    await panel.getByRole("button", { name: "Accept all checked" }).click()
    await see(asha, "1 to review")
    await draft("Bus tickets").getByRole("button", { name: "Discard" }).click()
    await see(asha, "all reviewed")
    assert.strictEqual(await panel.locator("li.draft").count(), 0)
    // The tab's count reloads on its own, after the panel's list: wait for it.
    await asha.locator("nav.tabs .badge").waitFor({ state: "detached", timeout: 15_000 })
    assert.strictEqual(await asha.locator("nav.tabs .badge").count(), 0)
    await see(asha, "Homestay advance")

    // On top of step 7's three expenses, ₹2,400 paid by Ravi and ₹9,000 by
    // Asha, each split among all four: ₹14,100 in all, a share of ₹3,525.
    await openTab(asha, "Balances")
    await see(asha, "is owed ₹6,675.00")
    assert.match(await balanceOf(asha, "Ravi Kumar"), /owes ₹525\.00/)
    assert.match(await balanceOf(asha, "Meera"), /owes ₹2,625\.00/)
    assert.match(await balanceOf(asha, "Dev"), /owes ₹3,525\.00/)
    assert.match(await balanceOf(asha, "Asha Rao"), /is owed ₹6,675\.00/)
    await asha.screenshot({ path: join(shots, "7-imported.png"), fullPage: true })

    // 7c. An Excel statement (D80), written here by SheetJS. The app turns
    // it into text and the test extractor drafts its rows, as for the PDF.
    // Asha discards them, so the balances stay as they are.
    const workbook = join(shots, "hdfc-february.xlsx")
    writeFileSync(workbook, statementWorkbook("february"))
    await asha.getByRole("button", { name: "Import a file" }).click()
    await panel.getByLabel("File to import").setInputFiles(workbook)
    await panel.getByRole("button", { name: "Upload" }).click()
    await see(asha, "3 rows, 1 skipped; 3 to review")
    assert.include(await panel.locator("ul.imports").innerText(), "hdfc-february.xlsx")
    assert.strictEqual(await panel.locator("li.draft").count(), 3)
    assert.strictEqual(await asha.locator("nav.tabs .badge").innerText(), "3")
    await asha.screenshot({ path: join(shots, "7c-import-xlsx.png"), fullPage: true })
    for (const description of ["Dinner at Rasoi", "Homestay advance", "Bus tickets"]) {
      await draft(description).getByRole("button", { name: "Discard" }).click()
      await draft(description).waitFor({ state: "detached", timeout: 15_000 })
    }
    assert.strictEqual(await panel.locator("li.draft").count(), 0)
    await openTab(asha, "Balances")
    assert.match(await balanceOf(asha, "Asha Rao"), /is owed ₹6,675\.00/)

    // 8. Ravi joins through an invite link and sees the event in his list.
    await openTab(asha, "People")
    const ravisRow = asha.locator("li.member", { hasText: "Ravi Kumar" })
    await ravisRow.getByRole("button", { name: "Invite" }).click()
    const link = await ravisRow.getByRole("textbox").inputValue()
    assert.match(link, /\/claim\//)
    const ravi = await (await browser.newContext(phone)).newPage()
    await ravi.goto(link)
    await signIn(ravi, "Ravi Kumar", "ravi@example.com", "You are invited")
    await ravi.getByRole("button", { name: "Join" }).click()
    await ravi.getByRole("heading", { name: /Coorg retreat/ }).waitFor()
    // As a participant of an event he sees no member detail (D6), so no
    // insights either, for now (TD14). Nor can he import.
    assert.strictEqual(await ravi.getByRole("button", { name: "Import a file" }).count(), 0)
    await openTab(ravi, "Insights")
    await insights(ravi).getByText("Only the organizers can see this for now.").waitFor()
    await ravi.getByRole("link", { name: "My events" }).click()
    await see(ravi, "Coorg retreat")

    // 8b. Meera signs in with the email Asha added her with. No invite link:
    // the event is in her list, and she is Meera in it (D81).
    const meera = await (await browser.newContext(phone)).newPage()
    meera.on("pageerror", (error: Error) => browserErrors.push(error.message))
    await meera.goto(origin)
    await signIn(meera, "Meera", "meera@example.com", "My events")
    await see(meera, "Coorg retreat")
    await meera.locator(".list-link", { hasText: "Coorg retreat" }).click()
    await meera.getByRole("heading", { name: /Coorg retreat/ }).waitFor()
    await asha.reload()
    await openTab(asha, "People")
    await asha.locator("li.member", { hasText: "Meera" }).getByText("joined").waitFor()
    await openTab(asha, "History")
    await see(asha, "Meera joined by signing in with their email")

    // 8c. Asha, the owner, makes Meera an admin from the People tab (D82).
    // Each person who has joined has a role picker; Dev, who has not, has
    // none.
    await openTab(asha, "People")
    const meerasRole = asha.getByLabel("Role of Meera")
    assert.strictEqual(await meerasRole.inputValue(), "participant")
    assert.strictEqual(await asha.locator("li.member", { hasText: "Dev" }).locator("select").count(), 0)
    assert.strictEqual(await asha.locator("li.member", { hasText: "Meera" }).locator(".tag", { hasText: "Admin" }).count(), 0)
    await meerasRole.selectOption({ label: "Admin" })
    await asha.locator("li.member", { hasText: "Meera" }).locator(".tag", { hasText: "Admin" }).waitFor()
    assert.strictEqual(await meerasRole.inputValue(), "admin")
    // On a phone, the picker stays inside the screen.
    const box = await meerasRole.boundingBox()
    assert.isAtMost(box.x + box.width, phone.viewport.width)
    await asha.screenshot({ path: join(shots, "8c-roles.png"), fullPage: true })
    // Asha is the only owner: she cannot step down, and is told why.
    const ashasRole = asha.getByLabel("Role of Asha Rao")
    await ashasRole.selectOption({ label: "Participant" })
    await see(asha, "An event keeps an owner: make someone else owner first")
    assert.strictEqual(await ashasRole.inputValue(), "owner")
    // As an admin, Meera now keeps the books: she may import.
    await meera.reload()
    await meera.getByRole("button", { name: "Import a file" }).waitFor({ timeout: 15_000 })
    await openTab(asha, "History")
    await see(asha, "Asha Rao made Meera an admin")

    // 9. A Coorg-like event, seeded through the API, for charts with real
    // numbers: at a phone's width and at a desktop's.
    const coorg = await seedRetreat(asha, origin)
    // A tab's own URL opens it.
    await asha.goto(`${origin}/spaces/${coorg}/insights`)
    await insights(asha).locator("svg[data-chart=members]").waitFor()
    assert.strictEqual(await tile(asha, "Collected"), "₹1,32,000")
    assert.strictEqual(await tile(asha, "Spent"), "₹1,23,800")
    assert.strictEqual(await tile(asha, "Left"), "₹7,200")
    assert.strictEqual(await tile(asha, "People"), "10")
    assert.deepStrictEqual(await barLabels(asha, "categories"), ["Accommodation", "Food", "Transport", "Activities", "Supplies"])
    assert.deepStrictEqual(await barLabels(asha, "over-time"), ["2026-02-13", "2026-02-14", "2026-02-15", "2026-02-16"])
    assert.deepStrictEqual(await barLabels(asha, "members"), ["Asha Rao", "Ravi", "Manoj", "Kiran"])
    await insights(asha).screenshot({ path: join(shots, "insights-phone.png") })
    // Keyboard focus shows the same tooltip as hover.
    await insights(asha).locator('svg[data-chart=members] g.viz-row[data-label="Kiran"]').focus()
    await see(asha, "owes ₹12,000.00")
    await insights(asha).locator("figure[aria-label='Who owes and who is owed']").screenshot({ path: join(shots, "insights-phone-tooltip.png") })
    // The same session in a wide window: the token is in the browser's storage.
    const wide = await (await browser.newContext({ ...desktop, storageState: await asha.context().storageState() })).newPage()
    wide.on("pageerror", (error: Error) => browserErrors.push(error.message))
    await wide.goto(`${origin}/spaces/${coorg}/insights`)
    await insights(wide).locator("svg[data-chart=members]").waitFor()
    await insights(wide).screenshot({ path: join(shots, "insights-desktop.png") })

    // 10. Asha makes a token for her agent, sees it once, and revokes it.
    await asha.getByRole("link", { name: "Agent tokens" }).click()
    await see(asha, "No tokens.")
    const tokenForm = asha.getByRole("form", { name: "New token" })
    await tokenForm.getByLabel("Name").fill("Claude on my laptop")
    await tokenForm.getByRole("button", { name: "Make a token" }).click()
    await see(asha, "Copy it now. It is not shown again.")
    assert.match(await asha.getByRole("textbox", { name: "Your new token" }).inputValue(), /^egre_/)
    await see(asha, "Claude on my laptop")
    await asha.screenshot({ path: join(shots, "8-agent-tokens.png"), fullPage: true })
    await asha.getByRole("button", { name: "Revoke" }).click()
    await see(asha, "No tokens.")

    assert.deepStrictEqual(browserErrors, [])
  } finally {
    await browser.close()
  }
}

layer(Scenario.layer, { excludeTestServices: true })("Web app journeys", (it) => {
  it.effect("sign in, create an event, add members, record, see balances, reverse", () =>
    Effect.gen(function* () {
      const app = yield* App
      // The app is served at / by the API, from the same origin.
      const index = yield* Effect.promise(() => fetch(`${app.origin}/spaces/anything`, { headers: { accept: "text/html" } }))
      assert.strictEqual(index.status, 200, "build the web app first: pnpm --filter @egre/web build")
      yield* Effect.tryPromise(() => walk(app.origin)).pipe(
        Effect.tapError(() => Effect.sync(() => console.error(app.log()))),
        Effect.orDie,
      )
    }))
})
