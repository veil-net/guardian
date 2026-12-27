import type { Page } from "@playwright/test"

import { asRole, dialog, discoverScope, expect, expectRealm, isMobile, productPages, test } from "./fixtures"

/**
 * Discover's overview over the fixture fleet. Every realm sums to 44 service
 * pairs in 7 days, 3 with no cryptography and 19 of the other 41 quantum-safe,
 * with 9 of 17 nodes reporting; office alone is 31 pairs, 1 with no
 * cryptography, 12 safe, 4 at critical risk. The certificates are 20 valid, 18
 * on ML-DSA, and 3 of the 6 endpoints pass.
 */

const showing = (page: Page, n: number) => page.getByText(new RegExp(`^Showing \\d+–\\d+ of ${n}$`))
const readiness = (page: Page) => page.getByRole("region", { name: "Readiness" })

test("every realm, summed: readiness, coverage, remediation, exposures, changes, certificates and endpoints", async ({ page }) => {
  await page.goto("/discover")
  await expect(page.getByRole("heading", { level: 1, name: "Discover", exact: true })).toBeVisible()
  await expectRealm(page, "all")
  // Out of the 41 that use cryptography: the 3 with none are neither at risk nor quantum-safe.
  await expect(readiness(page)).toContainText("46%")
  await expect(readiness(page)).toContainText("19 of 41 cryptographic pairs")
  // The mix in severity order, the worst first.
  await expect(
    readiness(page).getByRole("img", { name: /^Risk mix: \d+ critical, \d+ high, \d+ medium, 19 quantum-safe, \d+ not assessed, 3 no cryptography$/ })
  ).toBeVisible()
  await expect(readiness(page)).toContainText("of 17 nodes reporting")

  const stands = page.getByRole("region", { name: "Risk breakdown" })
  await expect(stands).toContainText("18 pairs at risk")
  await expect(stands.getByRole("list", { name: "Quantum-safe pairs by protocol" })).toContainText("TLS")
  await expect(stands.getByRole("link", { name: "TLS", exact: true })).toHaveAttribute("href", "/discover/inventory?realm=all&protocol=tls")
  await expect(stands.getByRole("link", { name: "Algorithms" })).toHaveAttribute("href", "/discover/inventory?tab=algorithms&realm=all")

  // The worst first, each opening its finding, from whichever realm it was seen in.
  const top = page.getByRole("list", { name: "Top exposures" }).or(page.getByRole("table").filter({ hasText: "Remediation" }))
  await expect(top.filter({ visible: true })).toContainText("office")
  await expect(page.getByRole("link", { name: "All 44 pairs" })).toHaveAttribute("href", "/discover/inventory?realm=all")

  const held = page.getByRole("region", { name: "Changes, certificates and endpoints" })
  await expect(held).toContainText("of 20 valid certificates use ML-DSA keys")
  await expect(held).toContainText("of 6 probed negotiate post-quantum key exchange")
  await expect(held.getByRole("link", { name: "Endpoints" })).toHaveAttribute("href", "/discover/endpoints")

  // The CBOM of every realm, in one file the API makes.
  await expect(page.getByRole("link", { name: "Export CBOM" })).toHaveAttribute("href", "/api/guardian/inventory/cbom?window=7d&source=all&policy=nist")
})

test("one realm's figures, each leading to its pairs, and back returns here", async ({ page }) => {
  await page.goto("/discover?realm=office")
  await expect(readiness(page)).toContainText("40%")
  await expect(readiness(page)).toContainText("12 of 30 cryptographic pairs")
  for (const name of ["Quantum-safe 12", "Medium 1", "High 11", "Critical 4", "Not assessed 2", "No cryptography 1"])
    await expect(readiness(page).getByRole("link", { name, exact: true })).toBeVisible()
  await expect(page.getByRole("link", { name: "Export CBOM" })).toHaveAttribute(
    "href",
    "/api/guardian/realms/office/inventory/cbom?window=7d&source=all&policy=nist"
  )

  await readiness(page).getByRole("link", { name: "Critical 4", exact: true }).click()
  await expect(page).toHaveURL(/\/discover\/inventory\?realm=office&risk=critical$/)
  await expect(showing(page, 4)).toBeVisible()
  await page.goBack()
  await expect(readiness(page)).toContainText("40%")

  await page.getByRole("link", { name: "Server", exact: true }).click()
  await expect(page).toHaveURL(/blocker=server/)
  await expect(showing(page, 9)).toBeVisible()
  await page.goBack()

  // Only the client must change, and its server is ready.
  await expect(page.getByText("2 pairs need only a client update")).toBeVisible()
  await page.getByRole("link", { name: "View pairs" }).click()
  await expect(page).toHaveURL(/blocker=ready/)
  await expect(showing(page, 2)).toBeVisible()
})

test("a protocol to replace is a remediation of its own, leading to its pairs", async ({ page }) => {
  await page.goto("/discover?realm=field")
  const remediation = page.getByRole("list", { name: "Remediation" })
  await expect(remediation).toContainText("Replace")
  await remediation.getByRole("link", { name: "Replace" }).click()
  await expect(page).toHaveURL(/\/discover\/inventory\?.*blocker=replace/)
  await expect(page.getByText(/^Showing \d+–\d+ of 1$/)).toBeVisible()
})

test("coverage first-hand: who is not reporting or not observing leads to the observers", async ({ page }) => {
  await page.goto("/discover?realm=office")
  await expect(readiness(page)).toContainText("of 6 nodes reporting")
  await readiness(page).getByRole("link", { name: "1 not observing, 1 not reporting" }).click()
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
  await discoverScope(page, { policy: "CNSA 2.0" })
  await expect(page).toHaveURL(/policy=cnsa/)
  // Under CNSA 2.0 only vault's ML-KEM-1024 still passes.
  await expect(readiness(page)).toContainText("3%")
  await expect(readiness(page)).toContainText("1 of 30 cryptographic pairs")
  await discoverScope(page, { window: "24 h" })
  await expect(page).toHaveURL(/window=24h/)
  await expect(readiness(page)).toContainText(/\d+ of 29 cryptographic pairs/)
  await expect(page.getByRole("link", { name: "Export CBOM" })).toHaveAttribute(
    "href",
    "/api/guardian/realms/office/inventory/cbom?window=24h&source=all&policy=cnsa"
  )
})

test("a realm nothing has been seen in says how to start", async ({ page }) => {
  await page.goto("/discover?realm=lab")
  await expect(page.getByText("No traffic assessed yet")).toBeVisible()
  await expect(page.getByText(/0 at risk/)).toHaveCount(0)
  // What this guardian holds is not a realm's: it still shows.
  await expect(page.getByRole("region", { name: "Certificates and endpoints" })).toContainText("of 20 valid certificates use ML-DSA keys")
})

test("a phone lists Discover's pages at the top of its overview", async ({ page }) => {
  test.skip(!isMobile(page), "a wide screen has the sidebar")
  await page.goto("/discover")
  await expect(productPages(page, "Discovery").getByRole("link")).toHaveText(["Inventory", "Migration plan", "TLS endpoints", "Reports", "Observers", "PQC Agent"])
})

test("a user is told it is not theirs, and nothing is asked", async ({ page }) => {
  await asRole(page, "user")
  const asked: string[] = []
  page.on("request", (r) => {
    if (/\/api\/guardian\/(realms\/[^/]+\/inventory|inventory|pki)\b/.test(r.url())) asked.push(r.url())
  })
  await page.goto("/discover")
  await expect(page.getByText("Auditor or Manager role required")).toBeVisible()
  await expect(page.getByText("Discover is available to the Auditor, Manager and Admin roles.")).toBeVisible()
  await expect(page.getByRole("link", { name: "Export CBOM" })).toHaveCount(0)
  expect(asked).toEqual([])
})
