import type { Page } from "@playwright/test"

import { asRole, expect, openPage, test } from "./fixtures"

/**
 * The migration plan, worked out from office's inventory in the fixture fleet:
 * 16 pairs at critical or high risk, gathered into the changes that fix them
 * (one per server that must change, one per application), highest impact
 * first. Under CNSA 2.0, 11 of office's 12 quantum-safe pairs would no longer
 * pass.
 */

const changes = (page: Page) => page.getByRole("list", { name: /^(More c|C)hanges$/ })
const change = (page: Page, title: RegExp) => changes(page).getByRole("listitem").filter({ has: page.getByRole("link", { name: title }) })

test("the changes, highest impact first: who changes, and what each fixes", async ({ page }) => {
  await page.goto("/discover/plan?realm=office")
  await expect(page.getByRole("heading", { level: 1, name: "Migration plan" })).toBeVisible()
  const brief = page.getByRole("region", { name: "The plan in brief" })
  await expect(brief).toContainText("At risk now")
  await expect(brief).toContainText(/16\s*pairs, from \d+ changes/)

  // The first few, then the rest on request.
  await expect(page.getByRole("list", { name: "Changes", exact: true }).getByRole("listitem")).toHaveCount(6)
  await page.getByRole("button", { name: "Show them" }).click()
  await expect(page.getByRole("list", { name: "More changes" })).toBeVisible()

  // Shares only fall as the list goes on.
  const shares = (await changes(page).getByText(/^(<1|\d+)%$/).allTextContents()).map((t) => (t === "<1%" ? 0.5 : Number(t.slice(0, -1))))
  expect(shares.length).toBeGreaterThan(6)
  expect([...shares].sort((a, b) => b - a)).toEqual(shares)

  const psql = change(page, /Offer a hybrid key exchange on 10\.20\.0\.12:5432$/)
  await expect(psql).toContainText("The server")
  await expect(psql).toContainText("psql · TLS 1.3 with x25519")

  // Only the client must change, and the registry already agrees post-quantum with curl.
  const node = change(page, /Update node on 2 machines$/)
  await expect(node).toContainText("The client")
  await expect(node.getByText("Quick win", { exact: true })).toBeVisible()
  await expect(node).toContainText("registry.npmjs.org:443 already agrees post-quantum with other clients")

  // Who must change cannot be told: find out first.
  await expect(change(page, /Find out which side holds back pkg\.office\.example\.gov:80$/)).toContainText("Cannot be told")
})

test("a change leads to the pairs it fixes", async ({ page }) => {
  await page.goto("/discover/plan?realm=office")
  await page.getByRole("button", { name: "Show them" }).click()
  await page.getByRole("link", { name: /Offer a hybrid key exchange on 10\.20\.0\.12:5432$/ }).click()
  await expect(page).toHaveURL(/\/discover\/inventory\?realm=office&q=10\.20\.0\.12%3A5432$/)
  await expect(page.getByRole("searchbox", { name: "Search connections" })).toHaveValue("10.20.0.12:5432")
  await expect(page.getByText(/^Showing \d+–\d+ of 1$/)).toBeVisible()
})

test("what the other policy would add, and the plan under it", async ({ page }) => {
  await page.goto("/discover/plan?realm=office")
  const cnsa = page.getByRole("heading", { name: "If you adopt CNSA 2.0" }).locator("xpath=ancestor::*[@data-slot='card'][1]")
  await expect(cnsa).toContainText("+11")
  await expect(cnsa).toContainText("pairs need a change")
  await expect(cnsa).toContainText("CNSA 2.0 wants ML-KEM-1024.")
  await cnsa.getByRole("button", { name: "See the plan under CNSA 2.0" }).click()
  await expect(page).toHaveURL(/policy=cnsa/)
  await expect(page.getByRole("tablist", { name: "Policy" }).getByRole("tab", { name: "CNSA 2.0" })).toHaveAttribute("aria-selected", "true")
  const nist = page.getByRole("heading", { name: "Under NIST / OMB" }).locator("xpath=ancestor::*[@data-slot='card'][1]")
  await expect(nist).toContainText("−11")
})

test("progress, against the dates it is measured by", async ({ page }) => {
  await page.goto("/discover/plan?realm=office")
  await expect(page.getByRole("heading", { name: "Progress" })).toBeVisible()
  for (const date of ["TLS 1.3 required", "PQ key establishment", "PQ signatures"]) await expect(page.getByText(date, { exact: true })).toBeVisible()
})

test("every realm's plan, and the realm each change is in", async ({ page }) => {
  await page.goto("/overview")
  await openPage(page, "Discover", "Migration plan")
  await expect(page).toHaveURL(/\/discover\/plan$/)
  await expect(page.getByLabel("Realm")).toHaveValue("all")
  await page.getByRole("button", { name: "Show them" }).click()
  await expect(change(page, /connectivity-check\.ubuntu\.com:80$/)).toContainText("field")
})

test("a user is told it is not theirs", async ({ page }) => {
  await asRole(page, "user")
  await page.goto("/discover/plan")
  await expect(page.getByText("The migration plan needs guardian-auditor")).toBeVisible()
})
