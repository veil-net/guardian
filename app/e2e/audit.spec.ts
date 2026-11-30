import type { Page } from "@playwright/test"

import { asRole, dialog, expect, isMobile, productPages, test } from "./fixtures"

/**
 * Audit's overview over the fixture deployment: guardian's mapping of six
 * frameworks as aligned tiles, its sixteen tests (three failing, five needing
 * attention) as an attention list, an open access review, one audit with a
 * request waiting, and two packs, one aborted and built again from here.
 * Every figure leads to the page behind it; guardian says it supplies
 * evidence, never that anything is compliant.
 */
const card = (page: Page, title: string) =>
  page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: title, exact: true }) })

/** A framework's tile in the strip, by its name. */
const tile = (page: Page, name: string) => page.getByRole("region", { name: "Frameworks" }).getByRole("group", { name, exact: true })

/** An attention list's items, whichever the screen shows: a line each. */
const items = (page: Page, title: string) => page.getByRole("region", { name: title, exact: true }).getByRole("listitem")

test("each framework's requirements by their tests, each leading to its controls", async ({ page }) => {
  await page.goto("/audit")
  await expect(page.getByRole("heading", { level: 1, name: "Audit", exact: true })).toBeVisible()
  await expect(page.getByText("Evidence and audit tests from this guardian, mapped to six frameworks.")).toBeVisible()
  await expect(page.getByText("Guardian supplies evidence; it does not certify compliance.")).toBeVisible()
  await expect(page.getByText(/^Guardian's mapping 2026\.11\.4$/)).toBeVisible()
  for (const [name, value, of, counts, coverage] of [
    ["SOC 2", "13", "of 61 mapped", /4\s*failing\s*4\s*need attention/, "Coverage · 8 full · 5 partial"],
    ["ISO 27001", "15", "of 93 mapped", /3\s*failing\s*3\s*need attention/, "Coverage · 14 full · 1 partial"],
    ["CPS 234", "5", "of 10 mapped", /1\s*failing\s*2\s*need attention/, "Coverage · 3 full · 2 partial"],
    ["CPS 230", "2", "of 5 mapped", /2\s*failing/, "Coverage · 0 full · 2 partial"],
    ["ASD ISM", "6", "of 16 mapped", /1\s*failing\s*3\s*need attention/, "Coverage · 6 full · 0 partial"],
    ["NIST 800-53", "31", "of 44 mapped", /6\s*failing\s*4\s*need attention/, "Coverage · 23 full · 8 partial"],
  ] as const) {
    const t = tile(page, name)
    await expect(t).toContainText(value)
    await expect(t).toContainText(of)
    await expect(t).toContainText(counts)
    await expect(t).toContainText(coverage)
  }
  // The mix has its words, for a screen reader as for the eye.
  await expect(tile(page, "SOC 2").getByRole("img")).toHaveAccessibleName("SOC 2 requirements by test status: 4 failing, 4 need attention, 3 passing, 2 untested")

  await tile(page, "ISO 27001").getByRole("link", { name: "Open ISO 27001 controls" }).click()
  await expect(page).toHaveURL(/\/audit\/controls\?framework=iso27001$/)
  await expect(page.getByRole("tab", { name: /^ISO 27001\b/ })).toHaveAttribute("aria-selected", "true")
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
  await expect(tile(page, "SOC 2")).toContainText(/13\s*untested/)
  await expect(page.getByRole("region", { name: "Frameworks" })).not.toContainText("passing")
})

test("the tests needing attention, worst first, each opened from its row", async ({ page }) => {
  await page.goto("/audit")
  const attention = page.getByRole("region", { name: "Tests needing attention", exact: true })
  await expect(attention).toContainText("8 of 16 · last run 3 Nov 06:00 UTC")
  if (!isMobile(page)) {
    await expect(attention).toContainText("3 failing")
    await expect(attention).toContainText("5 need attention")
  }
  const look = items(page, "Tests needing attention")
  await expect(look).toHaveCount(8)
  await expect(look.first()).toContainText("No commissioned computer runs on an expired credential")
  await expect(look.first()).toContainText("Exceptions 1 of 17 · Unassigned")
  await expect(look.nth(2)).toContainText("No expired certificate is still in service")
  await expect(look.nth(3)).toContainText("Admin accounts are kept to a minimum")
  await expect(look.last()).toContainText("Watched TLS endpoints use post-quantum key exchange")
  if (!isMobile(page)) {
    await expect(look.first()).toContainText("Protect")
    await expect(look.first()).toContainText("27 Oct 2026")
  }
  await expect(attention.getByRole("link", { name: "All tests" })).toHaveAttribute("href", "/audit/tests")

  await look.first().getByRole("link", { name: isMobile(page) ? /No commissioned computer runs/ : "Open test No commissioned computer runs on an expired credential" }).click()
  await expect(page).toHaveURL(/\/audit\/tests\?test=no-expired-machine-credential$/)
  await expect(dialog(page, "No commissioned computer runs on an expired credential")).toBeVisible()
})

test("the access review in progress, and what outside auditors wait on", async ({ page }) => {
  await page.goto("/audit")
  const review = card(page, "Access review")
  await expect(review).toContainText("In progress")
  await expect(review).toContainText("Access review · November 2026")
  await expect(review).toContainText("Open")
  await expect(review).toContainText(/2\s*of 6 accounts decided/)
  await expect(review.getByRole("progressbar", { name: "Access review · November 2026: 2 of 6 decided" })).toBeVisible()
  await expect(review).toContainText(/Period\s*1 Aug 2026 to 31 Oct 2026/)
  await expect(review).toContainText(/Started\s*kc-break-glass, 2 Nov 2026/)
  // The admin decides every undecided row but her own, which no other admin may decide.
  await expect(review).toContainText(/Undecided\s*4 accounts · 3 you can decide/)
  await expect(review.getByRole("link", { name: "Continue review" })).toHaveAttribute("href", "/audit/reviews?review=5f1c0a2e-0000-4000-8000-00000000b003")

  const requests = card(page, "Auditor requests")
  await expect(requests).toContainText("1 open · 2 open audits")
  const waiting = requests.getByRole("list", { name: "Open requests" }).getByRole("listitem")
  await expect(waiting).toHaveCount(1)
  await expect(waiting).toContainText("Break-glass account")
  await expect(waiting).toContainText("SOC 2 Type II · FY2026 · raised by e.marsh, 28 Oct 2026")
  await waiting.getByRole("link", { name: "Answer the request: Break-glass account" }).click()
  // The request itself, on its audit's page: focused, and its answer open for a manager.
  await expect(page).toHaveURL(/\/audit\/audits\/5f1c0a2e-0000-4000-8000-00000000c001\?request=5f1c0a2e-0000-4000-8000-00000000d003$/)
  await expect(page.getByRole("heading", { level: 1, name: "SOC 2 Type II · FY2026" })).toBeVisible()
  await expect(page.locator("#request-5f1c0a2e-0000-4000-8000-00000000d003")).toBeFocused()
  await expect(page.getByRole("form", { name: "Edit answer to Break-glass account" })).toBeVisible()
  await expect(page.getByRole("form", { name: /^Edit answer to/ })).toHaveCount(1)

  await page.goBack()
  await review.getByRole("link", { name: /Access review · November 2026/ }).click()
  await expect(page).toHaveURL(/\/audit\/reviews\?review=5f1c0a2e-0000-4000-8000-00000000b003$/)
})

test("an auditor reads the requests and the review, and decides nothing from here", async ({ page }) => {
  await asRole(page, "auditor")
  await page.goto("/audit")
  await expect(card(page, "Access review").getByRole("link", { name: "Open review" })).toBeVisible()
  await expect(card(page, "Access review")).not.toContainText("you can decide")
  const link = card(page, "Auditor requests").getByRole("link", { name: "Open the request: Break-glass account" })
  await expect(link).toHaveAttribute("href", "/audit/audits/5f1c0a2e-0000-4000-8000-00000000c001?request=5f1c0a2e-0000-4000-8000-00000000d003")
  // An auditor answers nothing: the request opens, its answer does not.
  await link.click()
  await expect(page.locator("#request-5f1c0a2e-0000-4000-8000-00000000d003")).toBeFocused()
  await expect(page.getByRole("form", { name: /^Edit answer to/ })).toHaveCount(0)
})

test("the packs built, how each settled, and what evidence can be made", async ({ page }) => {
  await page.goto("/audit")
  const recent = card(page, "Recent evidence packs")
  await expect(recent).toContainText("Signed with ES384 and ML-DSA-87")
  const packs = recent.getByRole("list", { name: "Recent evidence packs" }).getByRole("listitem")
  await expect(packs).toHaveCount(2)
  await expect(packs.first()).toContainText("CPS 234 · 1 Jan 2026 to 30 Sep 2026")
  await expect(packs.first()).toContainText("Aborted")
  await expect(packs.first()).toContainText("field · s.ibarra, 28 Oct 2026 · The download ended before the pack was complete.")
  await expect(packs.last()).toContainText("Complete")
  await expect(packs.last().getByRole("link", { name: "Manifest for the pack built 1 Oct 2026" })).toHaveAttribute(
    "href",
    "/api/guardian/audit/packs/5f1c0a2e-0000-4000-8000-00000000a001/manifest.json"
  )
  await expect(recent.getByRole("list", { name: "Evidence", exact: true })).toContainText("18 of 18 evidence items available")
  await expect(recent.getByRole("list", { name: "Evidence", exact: true })).toContainText("18 of 21 known gaps open, in every pack")

  // An aborted pack is built again on what it asked for.
  await packs.first().getByRole("button", { name: "Build again for CPS 234 · 1 Jan 2026 to 30 Sep 2026" }).click()
  const form = dialog(page, "Build evidence pack")
  await expect(form.getByRole("checkbox", { name: "CPS 234" })).toBeChecked()
  await expect(form.getByRole("checkbox", { name: "SOC 2" })).not.toBeChecked()
  await form.getByRole("button", { name: "Next" }).click()
  await expect(form.getByLabel("From")).toHaveValue("2026-01-01")
  await expect(form.getByLabel("To", { exact: true })).toHaveValue("2026-09-30")
  await expect(form.getByRole("checkbox", { name: "field" })).toBeChecked()
  await expect(form.getByRole("checkbox", { name: "office" })).not.toBeChecked()
})

test("its main action, and a phone's list of Audit's pages", async ({ page }) => {
  await page.goto("/audit")
  if (isMobile(page))
    await expect(productPages(page, "Audit").getByRole("link")).toHaveText(["Tests", "Controls", "Evidence", "Reviews", "Audits"])
  await page.getByRole("button", { name: "Build evidence pack" }).click()
  await expect(dialog(page, "Build evidence pack")).toBeVisible()
  await page.keyboard.press("Escape")
  // The evidence and its packs are a link away, from the packs' panel.
  await card(page, "Recent evidence packs").getByRole("link", { name: "All packs" }).click()
  await expect(page).toHaveURL(/\/audit\/evidence#packs$/)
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
