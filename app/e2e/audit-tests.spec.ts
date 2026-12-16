import type { Page } from "@playwright/test"

import { asRole, expect, isMobile, test, toast } from "./fixtures"

/**
 * Guardian's tests of its own records over the fixture deployment: sixteen,
 * three failing and five needing attention, as they last ran; on a phone,
 * grouped by status with passing folded away. An admin runs them now and
 * names who answers for one and how long it may stay wrong, in place,
 * and past that it reads overdue -- on the Overview too.
 */
const sheet = (page: Page) => page.locator("[data-slot=sheet-content]")

/** A test as the page lists it: its row on a wide screen, its button in its status's group on a phone. */
const listed = (page: Page, title: string) =>
  isMobile(page)
    ? page.locator("li").filter({ has: page.getByRole("button", { name: new RegExp(`^Open ${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) }) })
    : page.getByRole("row", { name: title, exact: true })

/** How many tests the page lists: the pager's line on a wide screen, the list's foot on a phone. */
const shown = (page: Page, n: number) => (isMobile(page) ? page.getByText(new RegExp(`^${n} tests?$`)) : page.getByText(new RegExp(`^Showing 1–${n} of ${n}$`)))

/** A phone's group of tests, by its status, as its heading's button says it: "Failing 3". */
const group = (page: Page, status: string) => page.getByRole("button", { name: new RegExp(`^${status}\\s*\\d+\\s*(Hide|Show)$`) })

test("every test with its status and since, what it found, its owner and deadline", async ({ page }) => {
  await page.goto("/audit/tests")
  await expect(page.getByRole("heading", { level: 1, name: "Tests" })).toBeVisible()
  if (isMobile(page)) {
    // A phone groups them by status, what needs doing open and passing folded away.
    await expect(group(page, "Failing")).toHaveAttribute("aria-expanded", "true")
    await expect(group(page, "Failing")).toContainText(/Failing\s*3/)
    await expect(group(page, "Needs attention")).toContainText(/Needs attention\s*5/)
    await expect(group(page, "Passing")).toHaveAttribute("aria-expanded", "false")
    await expect(group(page, "Passing")).toContainText(/Passing\s*8/)
    await expect(page.getByText("Last run 3 Nov 06:00 UTC · every hour, next run in 12m").filter({ visible: true })).toBeVisible()
  } else {
    const filter = page.getByRole("tablist", { name: "Filter tests" })
    await expect(filter.getByRole("tab", { name: "All 16" })).toHaveAttribute("aria-selected", "true")
    for (const name of ["Failing 3", "Needs attention 5", "Passing 8"]) await expect(filter.getByRole("tab", { name })).toBeVisible()
    await expect(page.getByText("Last run 3 Nov 06:00 UTC · every hour, next run in 12m").filter({ visible: true })).toBeVisible()
  }

  const weak = listed(page, "No connection uses a NULL cipher or TLS older than 1.2")
  await expect(weak).toContainText("6 of 43")
  await expect(weak).toContainText("21 Sep 2026")
  await expect(weak).toContainText("Discover")
  await expect(weak).toContainText("Unassigned")
  if (!isMobile(page)) {
    await expect(weak).toContainText("Failing")
    await expect(weak).toContainText("None")
    await expect(weak).toContainText("10 requirements in 5 frameworks")
    await expect(weak.getByTitle("SOC 2: CC3.2, CC4.1, CC6.7 · ISO 27001: 8.8, 8.24 · CPS 234: testing · ASD ISM: cryptography · NIST 800-53: CA-7, SC-8, SC-8(1)")).toBeVisible()
    // Worst first.
    await expect(page.locator("tbody tr").first()).toHaveAccessibleName("No commissioned node runs on an expired credential")
  } else {
    // In the failing group, worst first.
    await expect(page.getByRole("list", { name: "Failing", exact: true }).getByRole("listitem")).toHaveCount(3)
    await expect(page.getByRole("list", { name: "Failing", exact: true }).getByRole("listitem").first()).toContainText("No commissioned node runs on an expired credential")
    await group(page, "Passing").click()
    await expect(page.getByRole("list", { name: "Passing", exact: true }).getByRole("listitem")).toHaveCount(8)
  }
})

test("the status and the framework sit in the address, and a search narrows", async ({ page }) => {
  await page.goto("/audit/tests")
  const filter = page.getByRole("tablist", { name: "Filter tests" })
  if (isMobile(page)) await page.goto("/audit/tests?status=failing")
  else await filter.getByRole("tab", { name: "Failing 3" }).click()
  await expect(page).toHaveURL(/\/audit\/tests\?status=failing$/)
  await expect(shown(page, 3)).toBeVisible()

  await page.getByRole("combobox", { name: "Framework" }).selectOption({ label: "CPS 230" })
  await expect(page).toHaveURL(/\/audit\/tests\?status=failing&framework=cps230$/)
  await expect(shown(page, 1)).toBeVisible()
  await expect(listed(page, "No commissioned node runs on an expired credential")).toBeVisible()
  if (isMobile(page)) await expect(group(page, "Needs attention")).toHaveCount(0)
  else await expect(filter.getByRole("tab", { name: "All 2" })).toBeVisible()

  // Opened by its link, the page keeps the choice.
  await page.goto("/audit/tests?status=attention&framework=soc2")
  if (isMobile(page)) {
    await expect(group(page, "Needs attention")).toBeVisible()
    await expect(group(page, "Failing")).toHaveCount(0)
  } else await expect(page.getByRole("tab", { name: /^Needs attention/ })).toHaveAttribute("aria-selected", "true")
  await expect(page.getByRole("combobox", { name: "Framework" })).toHaveValue("soc2")

  await page.getByRole("searchbox", { name: "Search tests" }).fill("no such test")
  await expect(page.getByText("No tests match.")).toBeVisible()
  await page.getByRole("button", { name: "Clear filters" }).click()
  await expect(page).toHaveURL(/\/audit\/tests$/)
  await expect(shown(page, 16)).toBeVisible()
  await page.getByRole("searchbox", { name: "Search tests" }).fill("CC6.5")
  await expect(shown(page, 3)).toBeVisible()
})

test("a test opens with what it found, every change of status, and what it bears on", async ({ page }) => {
  await page.goto("/audit/tests")
  await page.getByRole("button", { name: "Open Everyone who can sign in has an authenticator" }).click()
  await expect(page).toHaveURL(/\/audit\/tests\?test=everyone-has-an-authenticator$/)
  const s = sheet(page)
  await expect(s.getByRole("heading", { name: "Everyone who can sign in has an authenticator" })).toBeVisible()
  await expect(s).toContainText("Audit test · Manage")
  await expect(s).toContainText("since 22 Sep 2026 · last run 3 Nov 06:00 UTC")
  await expect(s.getByRole("region", { name: "What it checks" })).toContainText(/Tested\s*5 items in the last run/)
  // When the API runs it next, by the fixtures' clock, and how often.
  await expect(s.getByRole("region", { name: "What it checks" })).toContainText(/Runs\s*Every hour, next run in 12m, and on demand by an admin/)
  await expect(s.getByRole("region", { name: "What it checks" })).toContainText(/Unreadable source\s*Marked Needs attention, never Passing/)
  await expect(s.getByRole("region", { name: "What it checks" }).getByRole("link", { name: "Manage" })).toHaveAttribute("href", "/manage")
  await expect(s.getByRole("list", { name: "Exceptions" }).getByRole("listitem")).toHaveText(["t.nguyenNo authenticator configured"])
  // Each change from the status before it; the oldest is the first run.
  await expect(s.getByRole("list", { name: "Status history", exact: true }).getByRole("listitem")).toHaveText([
    /^22 Sep 2026\s*Passing\s*to\s*Needs attention\s*1 of 5$/,
    /^2 Jun 2026\s*First run\s*Passing\s*0 of 4$/,
  ])
  // Each requirement it supports, with that requirement's own status.
  const bears = s.getByRole("list", { name: "Requirements it supports" }).getByRole("listitem")
  await expect(bears.filter({ hasText: "CC6.1" })).toContainText(/CC6\.1 Access is limited.*Needs attention/)
  await expect(s.getByRole("link", { name: "Open Manage" })).toHaveAttribute("href", "/manage")
  await s.getByRole("link", { name: /^CC6\.1/ }).click()
  await expect(page).toHaveURL(/\/audit\/controls\?framework=soc2&control=CC6\.1$/)
  await expect(sheet(page).getByRole("heading", { name: /^CC6\.1 Access is limited/ })).toBeVisible()
})

test("an admin runs every test now; an auditor or a manager runs none and edits nothing", async ({ page }) => {
  await page.goto("/audit/tests")
  await page.getByRole("button", { name: "Run tests" }).click()
  await expect(toast(page, "Tests complete: 3 failing, 5 need attention.")).toBeVisible()

  await asRole(page, "auditor")
  await page.reload()
  await expect(page.getByRole("heading", { level: 1, name: "Tests" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Run tests" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Edit / })).toHaveCount(0)

  await asRole(page, "manager")
  await page.reload()
  await expect(page.getByRole("heading", { level: 1, name: "Tests" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Run tests" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Edit / })).toHaveCount(0)
})

test("an admin names an owner and a deadline in place; past it the test reads overdue, on the Overview too", async ({ page }) => {
  const title = "No connection uses a NULL cipher or TLS older than 1.2"
  await page.goto("/audit/tests?test=no-weak-transport")
  const s = sheet(page)
  await expect(s.getByRole("heading", { name: title })).toBeVisible()

  await s.getByRole("button", { name: `Edit owner of ${title}` }).click()
  const owner = s.getByRole("form", { name: `Edit owner of ${title}` })
  await owner.getByRole("combobox", { name: `Owner of ${title}` }).selectOption({ label: "Morgan Hale (m.hale)" })
  await owner.getByRole("button", { name: "Save" }).click()
  await expect(toast(page, `Owner of “${title}” set to m.hale.`)).toBeVisible()
  await expect(owner).toHaveCount(0)
  await expect(s).toContainText("m.hale")

  await s.getByRole("button", { name: `Edit deadline of ${title}` }).click()
  const deadline = s.getByRole("form", { name: `Edit deadline of ${title}` })
  const days = deadline.getByRole("spinbutton", { name: `Deadline in days for ${title}` })
  await days.fill("400")
  await deadline.getByRole("button", { name: "Save" }).click()
  await expect(deadline.getByRole("alert")).toHaveText("Enter a whole number of days from 1 to 365, or leave empty.")
  await days.fill("7")
  await deadline.getByRole("button", { name: "Save" }).click()
  await expect(toast(page, `Deadline of “${title}” set to 7 days.`)).toBeVisible()
  await expect(s).toContainText("7 days")
  // Beside its status in the header, and beside the deadline it is past.
  await expect(s.getByText("Overdue")).toHaveCount(2)

  await page.keyboard.press("Escape")
  await expect(page).toHaveURL(/\/audit\/tests$/)
  await expect(listed(page, title)).toContainText("Overdue")

  await page.goto("/overview")
  const item = page
    .locator("[data-slot=card]")
    .filter({ has: page.getByRole("heading", { name: "Needs attention" }) })
    .getByRole("listitem")
    .filter({ hasText: `“${title}” is overdue` })
  await expect(item).toContainText("Failing since 21 Sep 2026; 7-day deadline exceeded. Owner: m.hale.")
  await item.getByRole("link").click()
  await expect(page).toHaveURL(/\/audit\/tests\?test=no-weak-transport$/)
})

test("a user is told the tests are not theirs", async ({ page }) => {
  await asRole(page, "user")
  await page.goto("/audit/tests")
  await expect(page.getByText("Auditor role required")).toBeVisible()
})
