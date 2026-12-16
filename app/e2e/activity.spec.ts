import type { Page } from "@playwright/test"

import { asRole, expect, facet, isMobile, pickFacet, test } from "./fixtures"

/**
 * Manage's record: what was done to accounts, to certificates and through
 * every realm's control, as one log newest first, read a page at a time from
 * the API's logs, each with its whole record as a CSV, narrowed by the facets
 * beside it. The fixture holds 4 account changes, 34 certificate entries and 1
 * control action (rugged-05 blocked in field).
 */

/** The record's lines: the table's rows on a wide screen, the list's on a phone. */
const lines = (page: Page) => page.locator("main tbody tr, main ol[aria-label=Activity] > li").filter({ visible: true })
const line = (page: Page, text: string | RegExp) => lines(page).filter({ hasText: text })

test("one record of accounts, certificates and control, newest first, with each record's CSV", async ({ page }) => {
  await page.goto("/manage/activity")
  await expect(page.getByRole("heading", { level: 1, name: "Activity" })).toBeVisible()
  await expect(page.getByText(/^Showing 1–20 of 39$/)).toBeVisible()
  await expect(lines(page).first()).toContainText("Created Thi Nguyen as a user")
  await expect(lines(page).first()).toContainText("Rhea Okafor")
  await expect(line(page, "Disabled Jo Wren")).toContainText("Done")
  await expect(line(page, "Probed nexus.office.example.gov:8443: failed")).toContainText("guardian")

  await expect(page.getByRole("link", { name: "Accounts CSV", exact: true })).toHaveAttribute("href", "/api/guardian/accounts/events.csv?")
  await expect(page.getByRole("link", { name: "Certificates CSV", exact: true })).toHaveAttribute("href", "/api/guardian/pki/events.csv?")
  await expect(page.getByRole("link", { name: "Service accounts CSV", exact: true })).toHaveAttribute("href", "/api/guardian/service-accounts/events.csv?")

  // One record alone, in the address, with its own CSV.
  await pickFacet(page, "Accounts")
  await expect(page).toHaveURL(/\/manage\/activity\?record=accounts$/)
  await expect(page.getByText(/^Showing 1–4 of 4$/)).toBeVisible()
  await expect(page.getByRole("link", { name: "Certificates CSV" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Remove the record filter" })).toBeVisible()
  await page.goto("/manage/activity?record=certificates")
  await expect(await facet(page, "Certificates")).toBeChecked()
  await expect(page.getByText(/^Showing 1–20 of 34$/)).toBeVisible()
  await expect(page.getByRole("link", { name: "Accounts CSV", exact: true })).toHaveCount(0)
})

test("the control record: each realm's action, its realm and what it reached, with every realm's CSV", async ({ page }) => {
  await page.goto("/manage/activity?record=control")
  await expect(page.getByText(/^Showing 1–1 of 1$/)).toBeVisible()
  await expect(line(page, "Blocked rugged-05 in field")).toContainText("Rhea Okafor")
  await expect(line(page, "Blocked rugged-05 in field")).toContainText("“Revoked rugged-05” · reached 4")
  await expect(line(page, "Blocked rugged-05 in field")).toContainText("Done")
  if (!isMobile(page)) await expect(line(page, "Blocked rugged-05 in field").getByRole("cell").nth(3)).toHaveText("Control")
  // One file, every realm's: beside the facet on a wide screen, over the table on a phone.
  await expect(page.getByRole("link", { name: "Control CSV" })).toHaveAttribute("href", "/api/guardian/control-events.csv?")
  // The node it names opens its sheet.
  await line(page, "Blocked rugged-05 in field").getByRole("button", { name: "Open node rugged-05" }).click()
  await expect(page.locator("[data-slot=sheet-content]")).toContainText("rugged-05")
})

test("the control record follows the realm scope; accounts and certificates are every realm's", async ({ page }) => {
  await page.goto("/manage/activity?realm=office")
  await expect(page.getByText(/^Showing 1–20 of 38$/)).toBeVisible()
  await expect(line(page, "Blocked rugged-05")).toHaveCount(0)
  await page.goto("/manage/activity?realm=field&record=control")
  await expect(line(page, "Blocked rugged-05 in field")).toBeVisible()
  // The control file follows the scope too: the realm's own.
  await expect(page.getByRole("link", { name: "Control CSV" })).toHaveAttribute("href", "/api/guardian/realms/field/control-events.csv?")
})

test("the outcome and actor facets narrow it, and Clear filters brings it back", async ({ page }) => {
  await page.goto("/manage/activity")
  await pickFacet(page, "guardian")
  await expect(page).toHaveURL(/\/manage\/activity\?actor=guardian$/)
  await expect(page.getByText(/^Showing 1–8 of 8$/)).toBeVisible()
  for (const l of await lines(page).all()) await expect(l).toContainText(/Probed|Observed/)
  await pickFacet(page, "Failed")
  await expect(page.getByText("No entry matches.")).toBeVisible()
  await page.getByRole("button", { name: "Clear filters" }).click()
  await expect(page).toHaveURL(/\/manage\/activity$/)
  await expect(page.getByText(/^Showing 1–20 of 39$/)).toBeVisible()
})

test("a person it names leads to their page, and a certificate opens its sheet", async ({ page }) => {
  await page.goto("/manage/activity")
  await line(page, "Revoked mail.example.gov").getByRole("button", { name: "Open certificate mail.example.gov" }).click()
  await expect(page.locator("[data-slot=sheet-content]")).toContainText("mail.example.gov")
  await page.keyboard.press("Escape")

  await line(page, "Disabled Jo Wren").getByRole("link", { name: "Jo Wren" }).click()
  await expect(page.getByRole("heading", { level: 1, name: "Jo Wren" })).toBeVisible()
})

/**
 * A change is recorded before Keycloak is asked, so the record can say how it
 * went: one Keycloak refused reads failed, and one the API never settled -- it
 * stopped while Keycloak was answering -- reads not confirmed.
 */
test("the record says which changes failed or were not confirmed", async ({ page }) => {
  await page.route("**/api/guardian/accounts/events*", async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as { items: object[]; next: string | null }
    await route.fulfill({
      response,
      json: {
        ...body,
        items: [
          { id: "x1", at: "2026-11-03T06:20:00Z", actor: "r.okafor", action: "signed-out", target: "t.nguyen", outcome: "failed", details: {}, sourceAddr: "10.4.0.12" },
          { id: "x2", at: "2026-11-03T06:12:00Z", actor: "r.okafor", action: "role-changed", target: "s.ibarra", outcome: "pending", details: { from: "guardian-auditor", to: "guardian-manager" }, sourceAddr: "10.4.0.12" },
          ...body.items,
        ],
      },
    })
  })
  await page.goto("/manage/activity")

  await expect(line(page, "Signed out Thi Nguyen everywhere")).toContainText("Failed")
  await expect(line(page, "Changed the role of Sol Ibarra: Auditor → Manager")).toContainText("Not confirmed")
  await expect(line(page, "Disabled Jo Wren")).toContainText("Done")

  // Searching "failed" leaves the failed lines alone: the sign-out, and the
  // probes and issues the record says failed.
  await page.getByRole("searchbox", { name: "Search activity" }).fill("failed")
  await expect(lines(page).filter({ hasText: "Signed out Thi Nguyen everywhere" })).toHaveCount(1)
  for (const l of await lines(page).all()) await expect(l).toContainText(/failed/i)
})

test("a failed certificate command says why, in conflux's words", async ({ page }) => {
  await page.route("**/api/guardian/pki/events*", async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as { items: object[]; next: string | null }
    await route.fulfill({
      response,
      json: {
        ...body,
        items: [
          { id: "f1", at: "2026-09-23T05:00:00Z", actor: "m.hale", action: "issued", outcome: "failed", authorityId: null, serial: null, details: {}, message: "name not allowed by the authority", sourceAddr: "10.4.0.14" },
          ...body.items,
        ],
      },
    })
  })
  await page.goto("/manage/activity?record=certificates")
  await expect(lines(page).first()).toContainText("Failed")
  await expect(lines(page).first()).toContainText("name not allowed by the authority")
  await expect(lines(page).first()).toContainText("Morgan Hale")
})

test("Load older reads the next page of the record the merge stops at, and no other", async ({ page }) => {
  // The account and certificate records each with a second page, empty.
  for (const log of ["accounts/events", "pki/events"]) {
    await page.route(`**/api/guardian/${log}?*`, async (route) => {
      if (new URL(route.request().url()).searchParams.has("cursor")) return route.fulfill({ json: { items: [], next: null } })
      const response = await route.fetch()
      const body = (await response.json()) as { items: object[] }
      await route.fulfill({ response, json: { ...body, next: "older" } })
    })
  }
  await page.goto("/manage/activity")
  const older = page.getByRole("button", { name: "Load older" })
  await expect(older).toBeVisible()
  const pages: string[] = []
  page.on("request", (r) => {
    if (new URL(r.url()).searchParams.has("cursor")) pages.push(new URL(r.url()).pathname)
  })
  await older.click()
  await expect.poll(() => pages.length).toBeGreaterThan(0)
  await expect(page.getByRole("button", { name: "Loading…" })).toHaveCount(0)
  expect(pages).toHaveLength(1)
  // The other record's next page is the next Load older's.
  await expect(older).toBeVisible()
})

test("reads older entries a page at a time, merging both records in order", async ({ page }) => {
  // The account record as a log with a second page: the merged record stops at
  // its first page's oldest entry until that page is read.
  await page.route("**/api/guardian/accounts/events*", async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get("cursor") === "older")
      return route.fulfill({
        json: {
          items: [{ id: "o1", at: "2026-06-03T11:05:00Z", actor: "r.okafor", action: "created", target: "m.hale", outcome: "done", details: { role: "guardian-auditor" }, sourceAddr: "10.4.0.12" }],
          next: null,
        },
      })
    const response = await route.fetch()
    const body = (await response.json()) as { items: object[] }
    await route.fulfill({ response, json: { ...body, next: "older" } })
  })
  await page.goto("/manage/activity")
  const search = page.getByRole("searchbox", { name: "Search activity" })
  // staging was issued in June, past the account record's first page.
  await search.fill("staging")
  await expect(page.getByText("No entry matches.")).toBeVisible()
  await page.getByRole("button", { name: "Load older" }).click()
  await expect(line(page, "Issued staging.office.example.gov")).toBeVisible()
  await search.fill("Morgan Hale as an auditor")
  await expect(line(page, "Created Morgan Hale as an auditor")).toBeVisible()
  await expect(page.getByRole("button", { name: "Load older" })).toHaveCount(0)
})

test.describe("who sees what", () => {
  test("an auditor reads the record and its CSVs", async ({ page }) => {
    await asRole(page, "auditor")
    await page.goto("/manage/activity")
    await expect(page.getByText(/^Showing 1–20 of 39$/)).toBeVisible()
    await expect(page.getByRole("link", { name: "Accounts CSV", exact: true })).toBeVisible()
  })

  test("a user is told it is not theirs", async ({ page }) => {
    await asRole(page, "user")
    await page.goto("/manage/activity")
    await expect(page.getByText("Auditor or Manager role required")).toBeVisible()
  })
})
