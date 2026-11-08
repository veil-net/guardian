import type { Page } from "@playwright/test"

import { asRole, expect, test } from "./fixtures"

/**
 * Manage's record: what was done to accounts and to certificates, as one log
 * newest first, read a page at a time from the API's two records, each with
 * its whole record as a CSV. The fixture holds 4 account changes and 34
 * certificate entries.
 */

/** The record's lines: the table's rows on a wide screen, the list's on a phone. */
const lines = (page: Page) => page.locator("main tbody tr, main ol[aria-label=Activity] > li").filter({ visible: true })
const line = (page: Page, text: string | RegExp) => lines(page).filter({ hasText: text })

test("one record of accounts and certificates, newest first, with each record's CSV", async ({ page }) => {
  await page.goto("/manage/activity")
  await expect(page.getByRole("heading", { level: 1, name: "Activity" })).toBeVisible()
  await expect(page.getByText(/^Showing 1–20 of 38$/)).toBeVisible()
  await expect(lines(page).first()).toContainText("Created Thi Nguyen as a user")
  await expect(lines(page).first()).toContainText("Rhea Okafor")
  await expect(line(page, "Disabled Jo Wren")).toContainText("Done")
  await expect(line(page, "Probed nexus.office.example.gov:8443: failed")).toContainText("guardian")

  await expect(page.getByRole("link", { name: "Accounts CSV" })).toHaveAttribute("href", "/api/guardian/accounts/events.csv?")
  await expect(page.getByRole("link", { name: "Certificates CSV" })).toHaveAttribute("href", "/api/guardian/pki/events.csv?")

  // One record alone, in the address, with its own CSV.
  const record = page.getByRole("tablist", { name: "Record" })
  await record.getByRole("tab", { name: "Accounts 4" }).click()
  await expect(page).toHaveURL(/\/manage\/activity\?record=accounts$/)
  await expect(page.getByText(/^Showing 1–4 of 4$/)).toBeVisible()
  await expect(page.getByRole("link", { name: "Certificates CSV" })).toHaveCount(0)
  await page.goto("/manage/activity?record=certificates")
  await expect(record.getByRole("tab", { name: "Certificates 34" })).toHaveAttribute("aria-selected", "true")
  await expect(page.getByRole("link", { name: "Accounts CSV" })).toHaveCount(0)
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
    await expect(page.getByText(/^Showing 1–20 of 38$/)).toBeVisible()
    await expect(page.getByRole("link", { name: "Accounts CSV" })).toBeVisible()
  })

  test("a user is told it is not theirs", async ({ page }) => {
    await asRole(page, "user")
    await page.goto("/manage/activity")
    await expect(page.getByText("Auditor role required")).toBeVisible()
  })
})
