import type { Page } from "@playwright/test"

import { asRole, dialog, expect, isMobile, productPages, test } from "./fixtures"

/**
 * Audit's overview over the fixture deployment: guardian's mapping of six
 * frameworks, its sixteen tests (three failing, five needing attention), an
 * open access review, one audit with a request waiting, and two packs, one
 * aborted. Every figure leads to the page behind it; guardian says it
 * supplies evidence, never that anything is compliant.
 */
const card = (page: Page, title: string) =>
  page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: title, exact: true }) })

test("each framework's requirements by their tests, each leading to its controls", async ({ page }) => {
  await page.goto("/audit")
  await expect(page.getByRole("heading", { level: 1, name: "Audit", exact: true })).toBeVisible()
  await expect(page.getByText("Guardian supplies evidence; it does not certify compliance.")).toBeVisible()
  const strip = page.getByRole("region", { name: "Frameworks" })
  for (const [name, value, of, note] of [
    ["SOC 2", "13", "of 61 mapped", "4 failing · 4 need attention"],
    ["ISO 27001", "15", "of 93 mapped", "3 failing · 3 need attention"],
    ["CPS 234", "5", "of 10 mapped", "1 failing · 2 need attention"],
    ["CPS 230", "2", "of 5 mapped", "2 failing"],
    ["ASD ISM", "6", "of 16 mapped", "1 failing · 3 need attention"],
    ["NIST 800-53", "31", "of 44 mapped", "6 failing · 4 need attention"],
  ] as const) {
    const figure = strip.locator("div").filter({ has: page.getByRole("link", { name, exact: true }) })
    await expect(figure).toContainText(value)
    await expect(figure).toContainText(of)
    await expect(figure).toContainText(note)
  }
  // The mix has its words, for a screen reader as for the eye.
  await expect(strip.getByRole("img", { name: "SOC 2 requirements by test status: 4 failing, 4 needs attention, 3 passing, 2 untested" })).toBeVisible()
  await expect(strip).toContainText("Coverage: 8 full · 5 partial")

  await strip.getByRole("link", { name: "ISO 27001", exact: true }).click()
  await expect(page).toHaveURL(/\/audit\/controls\?framework=iso27001$/)
  await expect(page.getByRole("tab", { name: "ISO 27001", exact: true })).toHaveAttribute("aria-selected", "true")
})

test("a framework whose requirements no test has reached says so, not that its tests pass", async ({ page }) => {
  // A fresh stack: no test has run yet, so every requirement is untested.
  await page.route("**/api/guardian/audit/catalogue", async (route) => {
    const response = await route.fetch()
    const catalogue = (await response.json()) as { frameworks: { controls: { status: string }[] }[] }
    for (const f of catalogue.frameworks) for (const c of f.controls) c.status = "untested"
    await route.fulfill({ response, json: catalogue })
  })
  await page.goto("/audit")
  const strip = page.getByRole("region", { name: "Frameworks" })
  const figure = strip.locator("div").filter({ has: page.getByRole("link", { name: "SOC 2", exact: true }) })
  await expect(figure).toContainText("Untested")
  await expect(strip).not.toContainText("All tests passing")
})

test("how the tests stand, worst first, each leading to the test", async ({ page }) => {
  await page.goto("/audit")
  const tests = card(page, "Tests")
  await expect(tests).toContainText(/Failing\s*3/)
  await expect(tests).toContainText(/Needs attention\s*5/)
  await expect(tests).toContainText(/Passing\s*8/)
  const look = tests.getByRole("list", { name: "Tests requiring review" }).getByRole("listitem")
  await expect(look).toHaveCount(7)
  await expect(look.first()).toContainText("No commissioned machine runs on an expired credential")
  await expect(look.first()).toContainText("Exceptions: 1 of 17 · since 27 Oct 2026")
  await expect(look.nth(5)).toContainText("Everyone who can sign in has an authenticator")
  await expect(look.last()).toContainText("2 more requiring review")
  // Every test, worst first: what it counts is failing, needing attention and not yet run alike.
  await expect(look.last().getByRole("link")).toHaveAttribute("href", "/audit/tests")

  await look.first().getByRole("link").click()
  await expect(page).toHaveURL(/\/audit\/tests\?test=no-expired-machine-credential$/)
  await expect(dialog(page, "No commissioned machine runs on an expired credential")).toBeVisible()
})

test("the latest access review, and what outside auditors wait on", async ({ page }) => {
  await page.goto("/audit")
  const review = card(page, "Access review")
  await expect(review).toContainText("Access review · November 2026")
  await expect(review).toContainText("Open")
  await expect(review.getByRole("progressbar", { name: "Access review · November 2026: 2 of 6 decided" })).toBeVisible()
  await expect(review).toContainText("Started by kc-break-glass, 2 Nov 2026")

  const requests = card(page, "Auditor requests")
  await expect(requests).toContainText("2 open audits")
  const waiting = requests.getByRole("list", { name: "Open requests" }).getByRole("listitem")
  await expect(waiting).toHaveCount(1)
  await expect(waiting).toContainText("Break-glass account")
  await expect(waiting).toContainText("SOC 2 Type II · FY2026 · e.marsh, 28 Oct 2026")
  await waiting.getByRole("link").click()
  await expect(page).toHaveURL(/\/audit\/audits\/5f1c0a2e-0000-4000-8000-00000000c001$/)
  await expect(page.getByRole("heading", { level: 1, name: "SOC 2 Type II · FY2026" })).toBeVisible()

  await page.goBack()
  await review.getByRole("link", { name: /Access review · November 2026/ }).click()
  await expect(page).toHaveURL(/\/audit\/reviews\?review=5f1c0a2e-0000-4000-8000-00000000b003$/)
})

test("the packs built, and what evidence can be made", async ({ page }) => {
  await page.goto("/audit")
  const packs = card(page, "Recent evidence packs").getByRole("list", { name: "Recent evidence packs" }).getByRole("listitem")
  await expect(packs).toHaveCount(2)
  await expect(packs.first()).toContainText("CPS 234 · 1 Jan 2026 to 30 Sep 2026")
  await expect(packs.first()).toContainText("Aborted")
  await expect(packs.last()).toContainText("Complete")
  await expect(packs.last().getByRole("link", { name: "Manifest for the pack built 1 Oct 2026" })).toHaveAttribute(
    "href",
    "/api/guardian/audit/packs/5f1c0a2e-0000-4000-8000-00000000a001/manifest.json"
  )

  const evidence = card(page, "Evidence")
  await expect(evidence).toContainText(/18\s*of 18 evidence items available/)
  await expect(evidence).toContainText("17 open of 20, included in every pack")
  await expect(evidence).toContainText("ES384 and ML-DSA-87")
})

test("its main actions, and a phone's list of Audit's pages", async ({ page }) => {
  await page.goto("/audit")
  if (isMobile(page))
    await expect(productPages(page, "Audit").getByRole("link")).toHaveText(["Tests", "Controls", "Evidence", "Reviews", "Auditors"])
  await page.getByRole("button", { name: "Build evidence pack" }).click()
  await expect(dialog(page, "Build evidence pack")).toBeVisible()
  await page.keyboard.press("Escape")
  await page.getByRole("link", { name: "Evidence library" }).click()
  await expect(page).toHaveURL(/\/audit\/evidence$/)
})

test("a user is told Audit is not theirs, and nothing of it is asked", async ({ page }) => {
  await asRole(page, "user")
  const asked: string[] = []
  page.on("request", (r) => {
    if (r.url().includes("/api/guardian/audit")) asked.push(r.url())
  })
  await page.goto("/audit")
  await expect(page.getByText("Auditor role required")).toBeVisible()
  expect(asked).toEqual([])
})
