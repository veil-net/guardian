import type { Page } from "@playwright/test"

import { asRole, expect, isMobile, openPage, sidebar, tabBar, test } from "./fixtures"

/**
 * Discover's reports over the fixture fleet: the CBOM, the inventory CSV and
 * every certificate as links the browser saves, over the choices at the top,
 * and a one-page readiness summary the browser prints. lab has no record yet.
 */

const downloads = (page: Page) => page.getByRole("region", { name: "Downloads", exact: true })

test("one realm: each download is a link over the choices", async ({ page }) => {
  await page.goto("/discover/reports?realm=office")
  await expect(page.getByRole("heading", { level: 1, name: "Reports" })).toBeVisible()
  await expect(downloads(page).getByRole("link", { name: "Download CBOM" })).toHaveAttribute(
    "href",
    "/api/guardian/realms/office/inventory/cbom?window=7d&source=all&policy=nist"
  )
  await expect(downloads(page).getByRole("link", { name: "Download CSV" }).first()).toHaveAttribute(
    "href",
    "/api/guardian/realms/office/inventory/csv?window=7d&source=all&policy=nist"
  )
  await expect(downloads(page).getByRole("link", { name: "Download CSV" }).last()).toHaveAttribute("href", "/api/guardian/pki/certificates/export.csv")

  await page.getByRole("tablist", { name: "Window" }).getByRole("tab", { name: "30 days" }).click()
  await page.getByRole("tablist", { name: "Network" }).getByRole("tab", { name: "Overlay" }).click()
  await page.getByRole("tablist", { name: "Policy" }).getByRole("tab", { name: "CNSA 2.0" }).click()
  await expect(page).toHaveURL(/\/discover\/reports\?realm=office&window=30d&source=overlay&policy=cnsa$/)
  await expect(downloads(page).getByRole("link", { name: "Download CBOM" })).toHaveAttribute(
    "href",
    "/api/guardian/realms/office/inventory/cbom?window=30d&source=overlay&policy=cnsa"
  )
  await expect(downloads(page)).toContainText("office · 30 days · overlay · CNSA 2.0")

  const [download] = await Promise.all([page.waitForEvent("download"), downloads(page).getByRole("link", { name: "Download CBOM" }).click()])
  expect(download.suggestedFilename()).toMatch(/^pqc-office-.*-cbom\.json$/)
})

test("every realm: the API's one CBOM, and a CSV for each realm", async ({ page }) => {
  await page.goto("/overview")
  await openPage(page, "Discover", "Reports")
  await expect(page).toHaveURL(/\/discover\/reports$/)
  await expect(page.getByRole("combobox", { name: "Realm" })).toHaveValue("all")
  await expect(downloads(page).getByRole("link", { name: "Download CBOM" })).toHaveAttribute(
    "href",
    "/api/guardian/inventory/cbom?window=7d&source=all&policy=nist"
  )
  // A CSV covers one realm: the inventory's is not offered across them, and says why.
  await expect(downloads(page).getByRole("button", { name: "Download CSV" })).toBeDisabled()

  for (const realm of ["office", "field"]) {
    await expect(page.getByRole("link", { name: `${realm} CBOM` }).filter({ visible: true })).toHaveAttribute(
      "href",
      `/api/guardian/realms/${realm}/inventory/cbom?window=7d&source=all&policy=nist`
    )
    await expect(page.getByRole("link", { name: `${realm} CSV` }).filter({ visible: true })).toHaveAttribute(
      "href",
      `/api/guardian/realms/${realm}/inventory/csv?window=7d&source=all&policy=nist`
    )
  }
  // Nothing recorded, nothing to export.
  await expect(page.getByRole("link", { name: "lab CBOM" })).toHaveCount(0)
  await expect(page.getByText("Nothing to export").filter({ visible: true })).toHaveCount(1)
})

test("the readiness summary, and it prints alone", async ({ page }) => {
  await page.goto("/discover/reports?realm=office")
  const summary = page.getByRole("article", { name: "Readiness summary" })
  await expect(summary).toContainText("Quantum readiness: office")
  // Out of the 30 pairs that use cryptography, as on the overview.
  await expect(summary).toContainText("40%")
  await expect(summary).toContainText("NIST / OMB policy · 7 days to 23 Sep 2026 · Prepared by Rhea Okafor")
  await expect(summary).toContainText("Server: 9 pairs. Client: 6 pairs, 2 with the server already quantum-safe.")
  await expect(summary).not.toContainText("Undetermined")
  await expect(summary.getByText(/fixed/i)).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Print summary" })).toBeVisible()

  await page.emulateMedia({ media: "print" })
  await expect(summary).toBeVisible()
  await expect(downloads(page)).toBeHidden()
  await expect(page.getByRole("heading", { level: 1, name: "Reports" })).toBeHidden()
  await expect(page.locator("header").first()).toBeHidden()
  if (isMobile(page)) await expect(tabBar(page)).toBeHidden()
  else await expect(sidebar(page)).toBeHidden()
})

test("a user is told they are not theirs", async ({ page }) => {
  await asRole(page, "user")
  await page.goto("/discover/reports")
  await expect(page.getByText("Auditor role required")).toBeVisible()
  await expect(page.getByText("Reports are available to the Auditor, Manager and Admin roles.")).toBeVisible()
  await expect(page.getByRole("link", { name: "Download CBOM" })).toHaveCount(0)
})
