// The web app's main journeys, proven on the real surface (D71): Chromium
// clicks through the built app (apps/web/dist) that the real API process
// serves, on its own Postgres database and OpenFGA store (the scenarios'
// harness). Run with `pnpm test:e2e`, which builds the app first.
//
// Asha signs up, creates an event, adds three members, records a ₹3,000
// dinner split equally among herself, Ravi and Meera, sees that Ravi and
// Meera each owe ₹1,000, reverses it with a reason, and sees everyone
// settled. Then she imports a bank statement, edits a draft, accepts two
// and sees the balances move. On the way: a validation error from the API in plain words, the
// history, the journal download, and Ravi joining through an invite link.
//
// Screenshots go to EGRE_SCREENSHOT_DIR (default: <tmp>/egre-screens), at a
// phone's width and twice its pixel density.
import { statementPdf } from "@egre/accounting/testing"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { App, password, Scenario } from "../scenarios/harness.ts"

// Playwright and Chromium are on the machine, not dependencies of the repo
// (NODE_PATH, PLAYWRIGHT_BROWSERS_PATH). Its types are not installed either.
// biome-ignore lint: Playwright's API, untyped here
const { chromium } = createRequire(import.meta.url)("playwright") as { chromium: any }
// biome-ignore lint: Playwright's API, untyped here
type Page = any

const shots = process.env.EGRE_SCREENSHOT_DIR ?? join(tmpdir(), "egre-screens")
const phone = { viewport: { width: 420, height: 900 }, deviceScaleFactor: 2 }

// Waits until the text is on the page.
const see = (page: Page, text: string | RegExp) => page.getByText(text).first().waitFor({ timeout: 15_000 })

const balanceOf = (page: Page, name: string): Promise<string> =>
  page.locator(".balance-row", { hasText: name }).first().innerText()

const signUp = async (page: Page, name: string, email: string, then: string) => {
  await page.getByLabel("Your name").fill(name)
  await page.getByLabel("Email").fill(email)
  await page.getByLabel("Password").fill(password)
  await page.getByRole("button", { name: "Sign up" }).click()
  await see(page, then)
}

const addMember = async (page: Page, displayName: string, handle?: string) => {
  const form = page.getByRole("form", { name: "Add member" })
  await form.getByLabel("Name").fill(displayName)
  if (handle !== undefined) await form.getByLabel("Handle").fill(handle)
  await form.getByRole("button", { name: "Add member" }).click()
}

const walk = async (origin: string) => {
  mkdirSync(shots, { recursive: true })
  const browser = await chromium.launch()
  try {
    const asha = await (await browser.newContext(phone)).newPage()
    const browserErrors: Array<string> = []
    asha.on("pageerror", (error: Error) => browserErrors.push(error.message))

    // 1. Sign up with email and password.
    await asha.goto(origin)
    await see(asha, "Create your account")
    await signUp(asha, "Asha Rao", "asha@example.com", "My events")
    await see(asha, "Nothing yet")

    // 2. Create an event: one call opens its books.
    await asha.getByRole("button", { name: "New event or group" }).click()
    await asha.getByLabel("Name").fill("Coorg retreat")
    await asha.getByRole("button", { name: "Create" }).click()
    await asha.getByRole("heading", { name: /Coorg retreat/ }).waitFor()
    await see(asha, "Everyone is settled up.")

    // 3. Members: three people join Asha. A bad handle is refused by the
    // API, and the error reads as words, not a schema.
    await addMember(asha, "Dev", "Dev!")
    await see(asha, "A handle is lowercase letters, digits and dashes")
    await addMember(asha, "Dev", "dev")
    await see(asha, "@dev")
    await addMember(asha, "Ravi Kumar", "ravi")
    await see(asha, "@ravi")
    await addMember(asha, "Meera", "meera")
    await see(asha, "@meera")
    const members = await asha.locator("section[aria-label=Members] li.member").count()
    assert.strictEqual(members, 4)

    // The events list, with the new event in it.
    await asha.getByRole("link", { name: "My events" }).click()
    await see(asha, "Coorg retreat")
    assert.include(await asha.locator(".list-link").first().innerText(), "you own it")
    await asha.screenshot({ path: join(shots, "1-events-list.png"), fullPage: true })
    await asha.locator(".list-link", { hasText: "Coorg retreat" }).click()
    await see(asha, "@meera")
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
    await see(asha, "Dinner at Rasoi")
    await asha.screenshot({ path: join(shots, "4-balances.png"), fullPage: true })

    // Reverse it, with a reason: everyone is back at zero.
    await asha.locator("li.entry", { hasText: "Dinner at Rasoi" }).getByRole("button", { name: "Reverse" }).click()
    const reverse = asha.getByRole("form", { name: "Reverse entry" })
    await reverse.getByLabel("Why reverse it?").fill("Entered by mistake")
    await reverse.getByRole("button", { name: "Reverse" }).click()
    await see(asha, "Everyone is settled up.")
    await see(asha, /reverses #1: Entered by mistake/)
    for (const name of ["Asha Rao", "Ravi Kumar", "Meera", "Dev"]) {
      assert.match(await balanceOf(asha, name), /settled up/, name)
    }
    await asha.screenshot({ path: join(shots, "5-reversed.png"), fullPage: true })

    // 5b. Import a bank statement (D9, D39). The e2e server reads it with the
    // test extractor (EGRE_TEST_EXTRACTOR=1): three rows, the third unsure,
    // and one it skips. Asha makes Ravi the payer of the dinner and accepts
    // it, accepts the homestay as checked, and discards the bus.
    const statement = join(shots, "hdfc-january.pdf")
    writeFileSync(statement, statementPdf())
    const panel = asha.locator("section[aria-label=Import]")
    await panel.getByLabel("PDF file").setInputFiles(statement)
    await panel.getByRole("button", { name: "Upload PDF" }).click()
    await see(asha, "3 rows, 1 skipped; 3 to review")
    const draft = (description: string) => panel.locator(`li.draft[aria-label="Draft ${description}"]`)
    assert.strictEqual(await panel.locator("li.draft").count(), 3)
    assert.strictEqual(await panel.locator("li.draft.unsure").count(), 1)
    assert.strictEqual(await draft("Bus tickets").locator(".tag.warn").innerText(), "Check this")
    // Nothing is recorded yet.
    await see(asha, "Everyone is settled up.")
    await asha.screenshot({ path: join(shots, "6-import-drafts.png"), fullPage: true })

    await draft("Dinner at Rasoi").getByLabel("Payer").selectOption({ label: "Ravi Kumar" })
    await draft("Dinner at Rasoi").getByRole("button", { name: "Accept" }).click()
    await see(asha, "2 to review")
    await draft("Homestay advance").getByRole("checkbox", { name: "Check Homestay advance" }).check()
    await panel.getByRole("button", { name: "Accept all checked" }).click()
    await see(asha, "1 to review")
    await draft("Bus tickets").getByRole("button", { name: "Discard" }).click()
    await see(asha, "all reviewed")
    assert.strictEqual(await panel.locator("li.draft").count(), 0)

    // ₹2,400 paid by Ravi and ₹9,000 by Asha, each split among all four.
    await see(asha, "is owed ₹6,150.00")
    assert.match(await balanceOf(asha, "Ravi Kumar"), /owes ₹450\.00/)
    assert.match(await balanceOf(asha, "Meera"), /owes ₹2,850\.00/)
    assert.match(await balanceOf(asha, "Dev"), /owes ₹2,850\.00/)
    assert.match(await balanceOf(asha, "Asha Rao"), /is owed ₹6,150\.00/)
    await see(asha, "Homestay advance")
    await asha.screenshot({ path: join(shots, "7-imported.png"), fullPage: true })

    // 6. History and the journal.
    await asha.locator("section[aria-label=History]").getByRole("button", { name: "Show" }).click()
    await see(asha, "Asha Rao recorded Dinner at Rasoi, ₹3,000.00")
    await see(asha, "Asha Rao reversed an entry: Entered by mistake")
    const [download] = await Promise.all([
      asha.waitForEvent("download"),
      asha.getByRole("link", { name: "Download journal" }).click(),
    ])
    const journal = readFileSync(await download.path(), "utf8")
    assert.include(journal, "Dinner at Rasoi")
    Scenario.hledgerCheck(journal)

    // 7. Ravi joins through an invite link and sees the event in his list.
    const ravisRow = asha.locator("li.member", { hasText: "Ravi Kumar" })
    await ravisRow.getByRole("button", { name: "Invite" }).click()
    const link = await ravisRow.getByRole("textbox").inputValue()
    assert.match(link, /\/claim\//)
    const ravi = await (await browser.newContext(phone)).newPage()
    await ravi.goto(link)
    await signUp(ravi, "Ravi Kumar", "ravi@example.com", "You are invited")
    await ravi.getByRole("button", { name: "Join" }).click()
    await ravi.getByRole("heading", { name: /Coorg retreat/ }).waitFor()
    await ravi.getByRole("link", { name: "My events" }).click()
    await see(ravi, "Coorg retreat")

    assert.deepStrictEqual(browserErrors, [])
  } finally {
    await browser.close()
  }
}

layer(Scenario.layer, { excludeTestServices: true })("Web app journeys", (it) => {
  it.effect("sign up, create an event, add members, record, see balances, reverse", () =>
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
