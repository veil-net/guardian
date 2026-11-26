import { readFile } from "node:fs/promises"
import type { Page } from "@playwright/test"

import { asRole, discoverScope, expect, expectRealm, isMobile, openPage, sidebar, tabBar, test } from "./fixtures"

/**
 * Discover's reports over the fixture fleet: the CBOM and the inventory CSV as
 * one matrix by realm, and every certificate, as links the browser saves over
 * the choices at the top, and a one-page readiness summary the browser prints.
 * lab has no record yet.
 */

const downloads = (page: Page) => page.getByRole("region", { name: "Inventory exports", exact: true })
const file = (page: Page, name: string) => downloads(page).getByRole("link", { name, exact: true })

test("one realm: each download is a link over the choices, in its format's column", async ({ page }) => {
  await page.goto("/discover/reports?realm=office")
  await expect(page.getByRole("heading", { level: 1, name: "Reports" })).toBeVisible()
  // What each file holds, once, over the matrix.
  await expect(downloads(page)).toContainText("CycloneDX 1.6 · JSON · every realm or one")
  await expect(downloads(page)).toContainText("CSV · M-23-02 columns · one realm per file")
  await expect(file(page, "Download office CBOM")).toHaveAttribute("href", "/api/guardian/realms/office/inventory/cbom?window=7d&source=all&policy=nist")
  await expect(file(page, "Download office inventory CSV")).toHaveAttribute("href", "/api/guardian/realms/office/inventory/csv?window=7d&source=all&policy=nist")
  await expect(page.getByRole("link", { name: "Download the certificates CSV" })).toHaveAttribute("href", "/api/guardian/pki/certificates/export.csv")

  await discoverScope(page, { window: "30 days", network: "Overlay", policy: "CNSA 2.0" })
  await expect(page).toHaveURL(/\/discover\/reports\?realm=office&window=30d&source=overlay&policy=cnsa$/)
  await expect(file(page, "Download office CBOM")).toHaveAttribute("href", "/api/guardian/realms/office/inventory/cbom?window=30d&source=overlay&policy=cnsa")
  await expect(downloads(page)).toContainText("30 days to 23 Sep 2026 · CNSA 2.0 · overlay")

  const [download] = await Promise.all([page.waitForEvent("download"), file(page, "Download office CBOM").click()])
  expect(download.suggestedFilename()).toBe("pqc-office-2026-09-23-cbom.json")
})

test("the certificates CSV is the API's: named for the day, every column, each cell escaped", async ({ page, baseURL }) => {
  await page.goto("/discover/reports")
  // A certificate whose name a spreadsheet would run as a formula, comma and all.
  const issued = await page.request.post("/api/guardian/pki/certificates", {
    headers: { origin: new URL(baseURL!).origin },
    data: { authorityId: "a7c1e2d4-5b6f-4a81-9c0d-1e2f3a4b5c01", algorithm: "ml-dsa-65", passphrase: "a passphrase", commonName: "=SUM(1,2)", names: ["a.example.gov"], profile: "server" },
  })
  expect(issued.ok()).toBe(true)

  const csv = page.getByRole("link", { name: "Download the certificates CSV" })
  await expect(csv).toHaveAttribute("title", "certificates-2026-09-23.csv")
  await expect(page.getByRole("region", { name: "Certificates", exact: true })).toContainText("certificates-2026-09-23.csv")
  const [download] = await Promise.all([page.waitForEvent("download"), csv.click()])
  expect(download.suggestedFilename()).toBe("certificates-2026-09-23.csv")
  const [header, ...lines] = (await readFile((await download.path())!, "utf8")).trimEnd().split("\r\n")
  expect(header).toBe(
    "serial,common_name,names,used_by,key,key_class,authentication,issuer,not_before,not_after,status,revoked_at,revocation_reason,key_origin,issued_at,issued_by,served_on"
  )
  expect(lines.find((l) => l.includes("SUM"))).toMatch(/^[0-9A-F:]+,"'=SUM\(1,2\)",a\.example\.gov,server,ML-DSA-65,/)
  // Served where the probe found it, as the API lists the endpoints.
  expect(lines.find((l) => l.startsWith("41:24:71:9C"))).toMatch(/,intranet\.office\.example\.gov:443$/)
})

test("every realm: the API's one CBOM, and a CSV for each realm", async ({ page }) => {
  await page.goto("/overview")
  await openPage(page, "Discover", "Reports")
  await expect(page).toHaveURL(/\/discover\/reports$/)
  await expectRealm(page, "all")
  await expect(file(page, "Download all realms CBOM")).toHaveAttribute("href", "/api/guardian/inventory/cbom?window=7d&source=all&policy=nist")
  // A CSV covers one realm: across them there is none, and the row says where they are.
  await expect(downloads(page).getByRole("link", { name: /all realms inventory CSV/ })).toHaveCount(0)
  await expect(downloads(page).getByText("Per realm, below").filter({ visible: true })).toHaveCount(isMobile(page) ? 0 : 1)

  for (const realm of ["office", "field"]) {
    await expect(file(page, `Download ${realm} CBOM`)).toHaveAttribute("href", `/api/guardian/realms/${realm}/inventory/cbom?window=7d&source=all&policy=nist`)
    await expect(file(page, `Download ${realm} inventory CSV`)).toHaveAttribute("href", `/api/guardian/realms/${realm}/inventory/csv?window=7d&source=all&policy=nist`)
  }
  // Nothing recorded, nothing to export: said once, across its files.
  await expect(page.getByRole("link", { name: "Download lab CBOM" })).toHaveCount(0)
  await expect(page.getByText("Nothing to export").filter({ visible: true })).toHaveCount(1)
  // What every file is read against.
  await expect(downloads(page)).toContainText("Built from flow records of 9 of 17 nodes.")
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
