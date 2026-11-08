import { readFile } from "node:fs/promises"

import { asRole, expect, nodeSheet, tableRows, test, toast } from "./fixtures"

test.beforeEach(async ({ page }) => {
  await page.goto("/protect/renewals")
})

test("lists the record newest first, twenty to a page", async ({ page }) => {
  await expect(page.getByText("71 entries · newest first")).toBeVisible()
  await expect(tableRows(page)).toHaveCount(20)
  await expect(tableRows(page).first()).toContainText("23 Sep 04:02")
  await expect(tableRows(page).first()).toContainText("node is revoked")
})

test("filters by outcome", async ({ page }) => {
  await page.getByRole("tab", { name: "Refused" }).click()
  await expect(tableRows(page)).toHaveCount(4)
  await expect(tableRows(page).filter({ hasText: "presented AnchorID does not match the node" })).toHaveCount(1)
  await page.getByRole("tab", { name: "Renewed" }).click()
  await expect(page.getByText("Showing 1–20 of 67")).toBeVisible()
})

test("exports the filtered rows as CSV", async ({ page }) => {
  await page.getByRole("tab", { name: "Refused" }).click()
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export" }).click()])
  expect(download.suggestedFilename()).toBe("renewals-2026-09-23.csv")
  const lines = (await readFile((await download.path())!, "utf8")).trim().split(/\r?\n/)
  expect(lines).toHaveLength(5)
  expect(lines[0]).toMatch(/node/i)
  expect(lines.slice(1).every((l) => l.includes("refused"))).toBe(true)
  await expect(toast(page, "renewals-2026-09-23.csv — 4 rows")).toBeVisible()
})

test("searches the record, and a node name opens that node", async ({ page }) => {
  await page.getByRole("searchbox", { name: "Search renewals" }).fill("does not match")
  await expect(page.getByRole("tab", { name: "Refused 1" })).toBeVisible()
  await page.getByRole("searchbox", { name: "Search renewals" }).fill("")
  await page.getByRole("button", { name: /rugged-05/ }).first().click()
  await expect(nodeSheet(page, "rugged-05")).toContainText("Reported lost in transit.")
})

test("the last day at a glance, and each outcome as a dot and its word", async ({ page }) => {
  const day = page.getByRole("region", { name: "The last day" })
  await expect(day).toContainText("Refused, 24 h4")
  await expect(day).toContainText("Latest refusalrugged-05")
  await expect(day).toContainText("node is revoked")
  await expect(tableRows(page).first().locator("td").nth(3)).toHaveText("refused")
})

test("a user is told the record is an auditor's, with no figures from it", async ({ page }) => {
  await asRole(page, "user")
  // Leave the admin's page first, so its poll is not counted as the user's.
  await page.goto("about:blank")
  const asked: string[] = []
  page.on("request", (r) => asked.push(new URL(r.url()).pathname))
  await page.goto("/protect/renewals")
  await expect(page.getByText("The renewal record needs guardian-auditor")).toBeVisible()
  await expect(page.getByRole("region", { name: "The last day" })).toHaveCount(0)
  expect(asked.filter((p) => p.startsWith("/api/guardian/") && p.includes("/renewals"))).toEqual([])
})
