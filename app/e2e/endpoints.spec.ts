import type { Page } from "@playwright/test"

import { asRole, dialog, expect, isMobile, openPage, test, toast } from "./fixtures"

/**
 * Discover's TLS endpoints, over the fixture deployment: 6 endpoints this
 * guardian probes, 3 of which hold post-quantum key exchange and 3 fail. They
 * were a tab of Certificates before the products redesign; they are a page of
 * Discover now, with every action and role as it was.
 */

const filter = (page: Page) => page.getByRole("tablist", { name: "Filter endpoints" })

test("every endpoint against the requirement, and a managed one opens its certificate", async ({ page }) => {
  await page.goto("/discover/endpoints")
  await expect(page.getByRole("heading", { level: 1, name: "TLS endpoints" })).toBeVisible()
  await expect(page.getByRole("region", { name: "Endpoints in brief" })).toContainText("of 6 hold post-quantum key exchange")
  await expect(page.getByRole("img", { name: "3 holds, 3 fails, 0 unreachable" })).toBeVisible()
  for (const name of ["All 6", "Failing 3", "Holding 3"]) await expect(filter(page).getByRole("tab", { name, exact: true })).toBeVisible()
  await filter(page).getByRole("tab", { name: "Failing 3", exact: true }).click()
  await expect(page.getByText(/^Showing \d+–\d+ of 3$/)).toBeVisible()
  if (isMobile(page)) return
  await filter(page).getByRole("tab", { name: "All 6", exact: true }).click()
  await expect(page.getByText("Not issued here")).toHaveCount(2)
  await page.getByRole("button", { name: "pkg.office.example.gov", exact: true }).click()
  await expect(page.locator("[data-slot=sheet-content]").getByText("Server certificate · Northern Command Issuing CA")).toBeVisible()
})

test("the certificates' failing figure leads here, filtered to the failing ones", async ({ page }) => {
  await page.goto("/manage/certificates")
  await page.getByRole("link", { name: /Endpoints that fail post-quantum/ }).click()
  await expect(page).toHaveURL(/\/discover\/endpoints\?filter=failing$/)
  await expect(filter(page).getByRole("tab", { name: "Failing 3" })).toHaveAttribute("aria-selected", "true")
})

test("the old tab of Certificates lands here", async ({ page }) => {
  await page.goto("/manage/certificates?tab=endpoints")
  await expect(page).toHaveURL(/\/discover\/endpoints\?tab=endpoints$/)
  await expect(page.getByRole("heading", { level: 1, name: "TLS endpoints" })).toBeVisible()
})

test("a manager watches an endpoint, and it is probed at once", async ({ page }) => {
  await asRole(page, "manager")
  await page.goto("/discover/endpoints")
  await page.getByRole("button", { name: "Watch an endpoint" }).click()
  const d = dialog(page, "Watch an endpoint")
  await d.getByLabel("Host").fill("https://wiki.office.example.gov")
  await d.getByRole("button", { name: "Watch and probe" }).click()
  await expect(d.getByText("A host is a name or an address, not a URL.")).toBeVisible()
  await d.getByLabel("Host").fill("wiki.office.example.gov")
  await d.getByRole("button", { name: "Watch and probe" }).click()
  await expect(toast(page, "wiki.office.example.gov:443 probed: unreachable.")).toBeVisible()
  await expect(filter(page).getByRole("tab", { name: "All 7" })).toBeVisible()
})

test("a manager probes one now, probes all, and stops watching one @desktop", async ({ page }) => {
  test.skip(isMobile(page), "the row actions are the wide table's")
  await asRole(page, "manager")
  await page.goto("/discover/endpoints")
  await page.getByRole("button", { name: "Probe mail.example.gov:443 now" }).click()
  await expect(toast(page, "mail.example.gov:443 probed: fails.")).toBeVisible()

  await page.getByRole("button", { name: "Probe all" }).click()
  await expect(toast(page, "Probed 6 endpoints.")).toBeVisible()

  await page.getByRole("button", { name: "More for mail.example.gov:443" }).click()
  await page.getByRole("menuitem", { name: "Stop watching" }).click()
  await expect(toast(page, "mail.example.gov:443 is no longer probed.")).toBeVisible()
  await expect(filter(page).getByRole("tab", { name: "All 5" })).toBeVisible()
})

test("an auditor reads them from Discover and acts on nothing", async ({ page }) => {
  await asRole(page, "auditor")
  await page.goto("/overview")
  await openPage(page, "Discover", "TLS endpoints")
  await expect(page).toHaveURL(/\/discover\/endpoints$/)
  await expect(filter(page).getByRole("tab", { name: "All 6" })).toBeVisible()
  for (const name of ["Watch an endpoint", "Probe all", /^Probe .* now$/, /^More for /])
    await expect(page.getByRole("button", { name })).toHaveCount(0)
})

test("a user is told they are not theirs", async ({ page }) => {
  await asRole(page, "user")
  const asked: string[] = []
  page.on("request", (r) => {
    if (r.url().includes("/api/guardian/pki/")) asked.push(r.url())
  })
  await page.goto("/discover/endpoints")
  await expect(page.getByText("TLS endpoints need guardian-auditor")).toBeVisible()
  await expect(page.getByRole("button", { name: "Watch an endpoint" })).toHaveCount(0)
  expect(asked).toEqual([])
})
