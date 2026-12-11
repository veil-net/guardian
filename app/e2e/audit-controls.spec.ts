import type { Page } from "@playwright/test"

import { asRole, dialog, expect, isMobile, test } from "./fixtures"

/**
 * Guardian's mapping over the fixture deployment: six frameworks, each
 * requirement with the status the API works out from its tests, its evidence,
 * its tests and the known gaps against it; and the framework's other
 * requirements, the deployer's own. Guardian's to adopt, never a finding.
 */
const sheet = (page: Page) => page.locator("[data-slot=sheet-content]")

/** A requirement as the page lists it: its row on a wide screen, its button on a phone. */
const listed = (page: Page, id: string) =>
  isMobile(page)
    ? page.getByRole("list", { name: "Requirements" }).getByRole("listitem").filter({ has: page.getByRole("button", { name: new RegExp(`^Open ${id.replace(/\./g, "\\.")} `) }) })
    : page.getByRole("row", { name: id, exact: true })

test("a framework's requirements, each with the status the server gives it, and the mapping said for what it is", async ({ page }) => {
  await page.goto("/audit/controls")
  await expect(page.getByRole("heading", { level: 1, name: "Controls" })).toBeVisible()
  const frameworks = page.getByRole("tablist", { name: "Framework" })
  // Each framework with how many of its requirements guardian maps.
  await expect(frameworks.getByRole("tab")).toHaveText([/^SOC 2\s*13$/, /^ISO 27001\s*15$/, /^CPS 234\s*5$/, /^CPS 230\s*2$/, /^ASD ISM\s*6$/, /^NIST 800-53\s*31$/])
  await expect(frameworks.getByRole("tab", { name: "SOC 2" })).toHaveAttribute("aria-selected", "true")
  if (!isMobile(page)) await expect(page.getByText("Guardian's mapping, for your auditor to review")).toBeVisible()
  await expect(page.getByText("Mapping 2026.11.4")).toBeVisible()
  await page.getByRole("button", { name: "About the mapping" }).hover()
  await expect(page.locator("[data-slot=tooltip-content]")).toHaveText(
    "Guardian's mapping is guidance for your compliance owner and auditor to review. It does not assert that any requirement is met."
  )
  await page.keyboard.press("Escape")

  // The framework's mapping in tiles: what it maps, how its tests stand, how fully it is evidenced, its gaps.
  const summary = page.getByRole("region", { name: "SOC 2 coverage" })
  await expect(summary.getByRole("group", { name: "SOC 2 · Trust Services Criteria 2017 (points of focus revised 2022)" })).toContainText(
    /13\s*of 61 requirements mapped\s*48 outside guardian's records/
  )
  await expect(summary.getByRole("group", { name: "Test status" })).toContainText(/3\s*of 13 passing\s*4\s*failing\s*4\s*need attention\s*2\s*untested/)
  await expect(summary.getByRole("group", { name: "Test status" }).getByRole("img")).toHaveAccessibleName(
    "SOC 2 requirements by test status: 4 failing, 4 need attention, 3 passing, 2 untested"
  )
  await expect(summary.getByRole("group", { name: "Coverage" })).toContainText(/8\s*of 13 fully evidenced\s*5\s*partial, the rest from your organisation/)
  await expect(summary.getByRole("group", { name: "Known gaps" })).toContainText(/3\s*open, of 3 recorded\s*Gaps 5, 6, 9/)
  await expect(summary.getByRole("link", { name: "Known gaps document" })).toHaveAttribute("href", "/api/guardian/audit/evidence/known-gaps?")
  await expect(page.getByRole("button", { name: "Build evidence pack for SOC 2" })).toBeVisible()

  const filter = page.getByRole("tablist", { name: "Filter requirements" })
  for (const name of ["All 13", "Failing 4", "Needs attention 4", "Passing 3", "Untested 2"]) await expect(filter.getByRole("tab", { name })).toBeVisible()
  const cc67 = listed(page, "CC6.7")
  await expect(cc67).toContainText("Data in transit is restricted and protected")
  await expect(cc67).toContainText("Failing")
  if (!isMobile(page)) {
    await expect(cc67).toContainText("Cryptographic inventory · Encryption-in-transit tests · Certificate inventory")
    await expect(cc67).toContainText("Full")
    // Its evidence and tests counted, and no gap against it.
    await expect(cc67.getByRole("cell").nth(3)).toHaveText("3")
    await expect(cc67.getByRole("cell").nth(4)).toHaveText("5")
    await expect(cc67.getByRole("cell").nth(5)).toHaveText("—")
  }

  await frameworks.getByRole("tab", { name: "ISO 27001" }).click()
  await expect(page).toHaveURL(/\/audit\/controls\?framework=iso27001$/)
  await expect(filter.getByRole("tab", { name: "All 15" })).toBeVisible()
  await expect(listed(page, "8.24")).toContainText(isMobile(page) ? "3 known gaps" : "Gaps 1, 17, 18")

  await filter.getByRole("tab", { name: "Failing 3" }).click()
  await expect(page).toHaveURL(/\/audit\/controls\?framework=iso27001&status=failing$/)
  await expect(page.getByText(/^Showing 1–3 of 3$/)).toBeVisible()
  await page.getByRole("combobox", { name: "Coverage" }).selectOption({ label: "Partial" })
  await expect(page.getByText(/^Showing 1–1 of 1$/)).toBeVisible()
  await expect(listed(page, "8.8")).toContainText("Technical vulnerabilities are identified and managed")
  await page.getByRole("searchbox", { name: "Search requirements" }).fill("no such requirement")
  await expect(page.getByText("No requirements match.")).toBeVisible()
  await page.getByRole("button", { name: "Clear filters" }).click()
  await expect(page.getByText(/^Showing 1–15 of 15$/)).toBeVisible()
})

test("the framework's other requirements are the deployer's own, by identifier", async ({ page }) => {
  await page.goto("/audit/controls?framework=iso27001")
  await expect(page.getByRole("region", { name: "ISO 27001 coverage" })).toContainText(/15\s*of 93 requirements mapped\s*78 outside guardian's records/)
  const outside = page.getByRole("list", { name: "ISO 27001 requirements outside guardian's records" })
  await expect(outside).toHaveCount(0)
  const toggle = page.getByRole("button", { name: "Show ISO 27001 requirements outside guardian's records" })
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await toggle.click()
  await expect(outside.getByRole("listitem")).toHaveCount(78)
  await expect(page.getByText("Governance, personnel, physical security and suppliers. Evidence for these comes from your organisation.")).toBeVisible()
  await page.getByRole("button", { name: "Hide ISO 27001 requirements outside guardian's records" }).click()
  await expect(outside).toHaveCount(0)
})

test("a requirement opens with its evidence to download, its tests and the gaps against it", async ({ page }) => {
  await page.goto("/audit/controls?framework=iso27001")
  await page.getByRole("button", { name: "Open 8.24 Cryptography is used according to defined rules" }).click()
  await expect(page).toHaveURL(/\/audit\/controls\?framework=iso27001&control=8\.24$/)
  const s = sheet(page)
  await expect(s.getByRole("heading", { name: "8.24 Cryptography is used according to defined rules" })).toBeVisible()
  await expect(s).toContainText("ISO 27001 · ISO/IEC 27001:2022, Annex A")
  await expect(s).toContainText("Full coverage · 4 evidence items · 6 audit tests · 3 known gaps")
  await expect(s).toContainText("Summarised by guardian; the framework's own text is authoritative.")
  await expect(s).toContainText(/Test status\s*Failing, the worst of its 6 audit tests/)
  await expect(s).toContainText(/Mapping\s*2026\.11\.4 · guidance for your compliance owner and auditor to review/)

  const evidence = s.getByRole("list", { name: "Evidence" }).getByRole("listitem")
  await expect(evidence).toHaveCount(4)
  const cbom = s.getByRole("link", { name: "Download Cryptographic inventory" })
  await expect(cbom).toHaveAttribute("href", "/api/guardian/audit/evidence/cbom?")
  await expect(cbom).toHaveAttribute("download", "")
  await expect(evidence.filter({ hasText: "Cryptographic inventory" })).toContainText("Last 90 days observed")
  await expect(evidence.filter({ hasText: "Key management record" })).toContainText("All records to date")
  const [file] = await Promise.all([page.waitForEvent("download"), s.getByRole("link", { name: "Download Certificate inventory" }).click()])
  expect(file.suggestedFilename()).toBe("certificate-inventory-start-to-2026-09-23.csv")

  const tests = s.getByRole("list", { name: "Audit tests" }).getByRole("listitem")
  await expect(tests).toHaveCount(6)
  await expect(tests.filter({ hasText: "No connection uses a NULL cipher or TLS older than 1.2" })).toContainText(/Failing.*6 of 43/)
  // Worst first.
  await expect(tests.first()).toContainText("Failing")
  await expect(tests.last()).toContainText("Passing")
  await expect(s.getByRole("list", { name: "Known gaps" }).getByRole("listitem")).toHaveText([
    /Gap 1\s*Internal hops behind caddy use plaintext HTTP\s*Open/,
    /Gap 17\s*The sealing key cannot be rotated in place\s*Open/,
    /Gap 18\s*Certificates: no OCSP/,
  ])

  // A pack for this framework, the steps opened on it.
  await s.getByRole("button", { name: "Build evidence pack for ISO 27001" }).click()
  const form = dialog(page, "Build evidence pack")
  await expect(form.getByRole("checkbox", { name: "ISO 27001" })).toBeChecked()
  await expect(form.getByRole("checkbox", { name: "SOC 2" })).not.toBeChecked()

  await form.getByRole("button", { name: "Cancel" }).click()
  await expect(form).toHaveCount(0)
  await s.getByRole("link", { name: "No connection uses a NULL cipher or TLS older than 1.2" }).click()
  await expect(page).toHaveURL(/\/audit\/tests\?test=no-weak-transport$/)
})

test("a requirement guardian covers in part says what is the deployer's", async ({ page }) => {
  await page.goto("/audit/controls?framework=soc2&control=CC7.3")
  const s = sheet(page)
  await expect(s.getByText("Partial coverage", { exact: true })).toBeVisible()
  await expect(s).toContainText("Guardian retains the events; evaluating them is the entity's responsibility.")
  await expect(s.getByRole("list", { name: "Known gaps" })).toHaveCount(0)
  await expect(s).toContainText("No known gaps are recorded against this requirement.")
})

test("an auditor reads it; a user is told it is not theirs", async ({ page }) => {
  await asRole(page, "auditor")
  await page.goto("/audit/controls?framework=nist-800-53")
  await expect(page.getByRole("tab", { name: "All 31" })).toBeVisible()
  await asRole(page, "user")
  await page.reload()
  await expect(page.getByText("Auditor role required")).toBeVisible()
})

test("the frameworks stay in the page's header as the page scrolls", async ({ page }) => {
  await page.goto("/audit/controls")
  const frameworks = page.getByRole("tablist", { name: "Framework" })
  await frameworks.getByRole("tab", { name: /^NIST 800-53/ }).click()
  await page.getByRole("combobox", { name: "Rows" }).selectOption("50")
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100)
  await expect(frameworks).toBeInViewport()

  // Nothing of the page beneath takes the pinned header's clicks, wherever the page is scrolled: at every point of
  // it, the header or something in it is on top.
  for (const top of [60, 120, 160, 600, 860]) {
    await page.evaluate((y) => window.scrollTo(0, y), top)
    const over = await frameworks.evaluate((el) => {
      // The header that pins, whether or not it has yet: on a phone the list of Audit's pages passes first.
      let head: Element | null = el
      while (head && getComputedStyle(head).position !== "sticky") head = head.parentElement
      if (!head) return ["no pinned header"]
      const box = head.getBoundingClientRect()
      const found: string[] = []
      for (let x = box.left + 4; x < Math.min(box.right, window.innerWidth) - 4; x += 12)
        for (let y = Math.max(box.top, 56) + 4; y < box.bottom - 4; y += 12) {
          const at = document.elementFromPoint(x, y)
          if (at && !head.contains(at)) found.push(at.getAttribute("aria-label") ?? at.textContent?.slice(0, 40) ?? at.tagName)
        }
      return [...new Set(found)]
    })
    expect(over, `scrolled ${top}`).toEqual([])
  }

  // A framework chosen from down the page starts at its top. ISO 27001's page is long enough to stay down otherwise.
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100)
  await frameworks.getByRole("tab", { name: /^ISO 27001/ }).click()
  await expect(frameworks.getByRole("tab", { name: /^ISO 27001/ })).toHaveAttribute("aria-selected", "true")
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
  expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeGreaterThan(100)
})

test("on a phone Audit's pages are listed over the page's header, and scroll away before the frameworks pin", async ({ page }) => {
  test.skip(!isMobile(page), "a phone's list of the product's pages")
  await page.goto("/audit/controls")
  const pages = page.getByRole("navigation", { name: "Audit pages" })
  const frameworks = page.getByRole("tablist", { name: "Framework" })
  await expect(pages).toBeVisible()
  const top = async (of: typeof pages) => (await of.boundingBox())?.y ?? 0
  expect(await top(pages)).toBeLessThan(await top(page.getByRole("heading", { name: "Controls", level: 1 })))
  // The last of them can be brought on screen (that nothing covers it there, in a short window, has no test).
  await pages.getByRole("link", { name: "Audits" }).scrollIntoViewIfNeeded()
  await expect(pages.getByRole("link", { name: "Audits" })).toBeInViewport()
  // While the list is still passing, the header has not reached the top: it is not yet pinned, and nothing of it folds.
  await page.evaluate(() => window.scrollTo(0, 60))
  await expect(page.getByText("Framework requirements mapped to guardian's evidence and audit tests.")).toBeInViewport()
  await expect(page.locator("[data-stuck]")).toHaveCount(0)
  await page.mouse.wheel(0, 900)
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(300)
  await expect(frameworks).toBeInViewport()
  await expect(pages).not.toBeInViewport()
  // The header kept no more room under it than its folded description took (42 px here): no blank band where the list was.
  const kept = await page.locator("[data-stuck]").evaluate((head) => parseFloat(getComputedStyle(head).marginBottom))
  expect(kept).toBeLessThan(80)
})
