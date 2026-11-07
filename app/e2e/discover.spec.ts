import type { Page } from "@playwright/test"

import { asRole, dialog, expect, isMobile, productPages, test } from "./fixtures"

/**
 * Discover's overview over the fixture fleet. Every realm sums to 41 service
 * pairs in 7 days, 19 of them quantum-safe, with 9 of 17 machines reporting;
 * office alone is 31 pairs, 12 safe, 5 at critical risk. The certificates are
 * 20 live, 18 on ML-DSA, and 3 of the 6 endpoints hold.
 */

const showing = (page: Page, n: number) => page.getByText(new RegExp(`^Showing \\d+–\\d+ of ${n}$`))
const readiness = (page: Page) => page.getByRole("region", { name: "Readiness" })

test("every realm, summed: readiness, coverage, who must change, exposures, changes, certificates and endpoints", async ({ page }) => {
  await page.goto("/discover")
  await expect(page.getByRole("heading", { level: 1, name: "Discover", exact: true })).toBeVisible()
  await expect(page.getByLabel("Realm")).toHaveValue("all")
  await expect(readiness(page)).toContainText("46%")
  await expect(readiness(page)).toContainText("of 41 service pairs quantum-safe")
  await expect(readiness(page).getByRole("img", { name: /^Risk mix: 19 quantum-safe, \d+ medium, \d+ high, \d+ critical, \d+ not assessed$/ })).toBeVisible()
  await expect(readiness(page)).toContainText("of 17 machines reporting")

  const stands = page.getByRole("region", { name: "Where it stands" })
  await expect(stands).toContainText("19 pairs at risk")
  await expect(stands.getByRole("list", { name: "Quantum-safe pairs by protocol" })).toContainText("TLS 1.3")
  await expect(stands.getByRole("link", { name: "Algorithms" })).toHaveAttribute("href", "/discover/inventory?tab=algorithms&realm=all")

  // The worst first, each opening its finding, from whichever realm it was seen in.
  const top = page.getByRole("list", { name: "Top exposures" }).or(page.getByRole("table").filter({ hasText: "Who must change" }))
  await expect(top.filter({ visible: true })).toContainText("field")
  await expect(page.getByRole("link", { name: "All 41 pairs" })).toHaveAttribute("href", "/discover/inventory?realm=all")

  const held = page.getByRole("region", { name: "Changes, certificates and endpoints" })
  await expect(held).toContainText("of 20 live certificates on ML-DSA")
  await expect(held).toContainText("of 6 hold post-quantum key exchange")
  await expect(held.getByRole("link", { name: "Endpoints" })).toHaveAttribute("href", "/discover/endpoints")

  // The CBOM of every realm, in one file the API makes.
  await expect(page.getByRole("link", { name: "Export CBOM" })).toHaveAttribute("href", "/api/guardian/inventory/cbom?window=7d&source=all&policy=nist")
})

test("one realm's figures, each leading to its pairs, and back returns here", async ({ page }) => {
  await page.goto("/discover?realm=office")
  await expect(readiness(page)).toContainText("39%")
  await expect(readiness(page)).toContainText("of 31 service pairs quantum-safe")
  for (const name of ["Quantum-safe 12", "Medium 1", "High 11", "Critical 5", "Not assessed 2"])
    await expect(readiness(page).getByRole("link", { name, exact: true })).toBeVisible()
  await expect(page.getByRole("link", { name: "Export CBOM" })).toHaveAttribute(
    "href",
    "/api/guardian/realms/office/inventory/cbom?window=7d&source=all&policy=nist"
  )

  await readiness(page).getByRole("link", { name: "Critical 5", exact: true }).click()
  await expect(page).toHaveURL(/\/discover\/inventory\?realm=office&risk=critical$/)
  await expect(showing(page, 5)).toBeVisible()
  await page.goBack()
  await expect(readiness(page)).toContainText("39%")

  await page.getByRole("link", { name: "The server", exact: true }).click()
  await expect(page).toHaveURL(/blocker=server/)
  await expect(showing(page, 9)).toBeVisible()
  await page.goBack()

  // The quickest fixes: only the client must change, and its server is ready.
  await expect(page.getByText("2 client-blocked pairs reach servers already ready")).toBeVisible()
  await page.getByRole("link", { name: "See them" }).click()
  await expect(page).toHaveURL(/blocker=ready/)
  await expect(showing(page, 2)).toBeVisible()
})

test("coverage first-hand: who is silent or not observing leads to the observers", async ({ page }) => {
  await page.goto("/discover?realm=office")
  await expect(readiness(page)).toContainText("of 6 machines reporting")
  await readiness(page).getByRole("link", { name: "1 not observing, 1 silent" }).click()
  await expect(page).toHaveURL(/tab=observers/)
  await expect(page.getByRole("tablist", { name: "Filter by coverage" })).toBeVisible()
})

test("what changed is never called fixed, only no longer observed", async ({ page }) => {
  await page.goto("/discover?realm=office")
  for (const word of ["Became quantum-safe", "Regressed: now at risk", "No longer observed"])
    await expect(page.getByText(word, { exact: true }).first()).toBeVisible()
  await expect(page.getByText(/fixed/i)).toHaveCount(0)
})

test("a top exposure opens its finding", async ({ page }) => {
  await page.goto("/discover?realm=office")
  await page.getByRole("button", { name: /^Open 10\.20\.0\.9:6514\b/ }).first().click()
  const sheet = dialog(page, "10.20.0.9:6514")
  await expect(sheet).toContainText("Critical risk")
  await expect(sheet).toContainText("RSA key transport, no forward secrecy.")
})

test("the policy and the window are asked of the API, and kept in the address", async ({ page }) => {
  await page.goto("/discover?realm=office")
  await page.getByRole("tablist", { name: "Policy" }).getByRole("tab", { name: "CNSA 2.0" }).click()
  await expect(page).toHaveURL(/policy=cnsa/)
  // Under CNSA 2.0 only vault's ML-KEM-1024 still passes.
  await expect(readiness(page)).toContainText("3%")
  await page.getByRole("tablist", { name: "Window" }).getByRole("tab", { name: "24 h" }).click()
  await expect(page).toHaveURL(/window=24h/)
  await expect(readiness(page)).toContainText("of 30 service pairs quantum-safe")
  await expect(page.getByRole("link", { name: "Export CBOM" })).toHaveAttribute(
    "href",
    "/api/guardian/realms/office/inventory/cbom?window=24h&source=all&policy=cnsa"
  )
})

test("a realm nothing has been seen in says how to start", async ({ page }) => {
  await page.goto("/discover?realm=lab")
  await expect(page.getByText("Nothing assessed yet")).toBeVisible()
  await expect(page.getByText(/0 at risk/)).toHaveCount(0)
  // What this guardian holds is not a realm's: it still shows.
  await expect(page.getByRole("region", { name: "Certificates and endpoints" })).toContainText("of 20 live certificates on ML-DSA")
})

test("a phone lists Discover's pages at the top of its overview", async ({ page }) => {
  test.skip(!isMobile(page), "a wide screen has the sidebar")
  await page.goto("/discover")
  await expect(productPages(page, "Discover").getByRole("link")).toHaveText(["Inventory", "Migration plan", "TLS endpoints", "Reports"])
})

test("a user is told it is not theirs, and nothing is asked", async ({ page }) => {
  await asRole(page, "user")
  const asked: string[] = []
  page.on("request", (r) => {
    if (/\/api\/guardian\/(realms\/[^/]+\/inventory|inventory|pki)\b/.test(r.url())) asked.push(r.url())
  })
  await page.goto("/discover")
  await expect(page.getByText("Discover needs guardian-auditor")).toBeVisible()
  await expect(page.getByRole("link", { name: "Export CBOM" })).toHaveCount(0)
  expect(asked).toEqual([])
})
