import { readFile } from "node:fs/promises"

import { asRole, expect, nodeSheet, tableRows, test } from "./fixtures"

test.beforeEach(async ({ page }) => {
  await page.goto("/protect/renewals")
})

test("lists the record newest first, twenty to a page", async ({ page }) => {
  await expect(page.getByText("71 entries · newest first")).toBeVisible()
  await expect(tableRows(page)).toHaveCount(20)
  await expect(tableRows(page).first()).toContainText("23 Sep 04:02")
  await expect(tableRows(page).first()).toContainText("node is revoked")
  // Every page of every realm's record is read: there is nothing older.
  await expect(page.getByRole("button", { name: "Read older" })).toHaveCount(0)
})

test("filters by outcome and realm, kept in the address", async ({ page }) => {
  await page.getByRole("tab", { name: "Refused" }).click()
  await expect(tableRows(page)).toHaveCount(4)
  await expect(tableRows(page).filter({ hasText: "presented AnchorID does not match the node" })).toHaveCount(1)
  await expect(page).toHaveURL(/\/protect\/renewals\?outcome=refused$/)

  await page.getByRole("combobox", { name: "Realm" }).selectOption("field")
  await expect(page).toHaveURL(/\/protect\/renewals\?outcome=refused&realm=field$/)
  await expect(tableRows(page)).toHaveCount(3)
  await page.reload()
  await expect(page.getByRole("tab", { name: "Refused" })).toHaveAttribute("aria-selected", "true")
  await expect(tableRows(page)).toHaveCount(3)

  await page.getByRole("tab", { name: "Renewed" }).click()
  await page.getByRole("combobox", { name: "Realm" }).selectOption("")
  await expect(page.getByText("Showing 1–20 of 67")).toBeVisible()
})

test("exports a realm's whole record as the API's CSV, one file a realm", async ({ page }) => {
  // Every realm: a file each.
  await page.getByRole("button", { name: "Export CSV" }).click()
  const menu = page.getByRole("menu")
  for (const realm of ["guardian realm", "office", "field", "lab"]) {
    await expect(menu.getByRole("menuitem", { name: new RegExp(`^${realm} \\(CSV\\)$`) })).toBeVisible()
  }
  await page.keyboard.press("Escape")

  // One realm: its file, every outcome, whatever the filter.
  await page.getByRole("combobox", { name: "Realm" }).selectOption("field")
  await expect(page.getByText("23 entries · newest first")).toBeVisible()
  await page.getByRole("tab", { name: "Refused" }).click()
  await expect(page.getByText("3 entries · newest first")).toBeVisible()
  const link = page.getByRole("link", { name: "Export CSV" })
  await expect(link).toHaveAttribute("href", "/api/guardian/realms/field/renewals/history.csv?")
  const [download] = await Promise.all([page.waitForEvent("download"), link.click()])
  expect(download.suggestedFilename()).toMatch(/^renewals-field-start-to-\d{4}-\d{2}-\d{2}\.csv$/)
  const lines = (await readFile((await download.path())!, "utf8")).trim().split(/\r?\n/)
  expect(lines[0]).toBe("at,node_id,node,outcome,reason,source_addr,presented_anchor_id")
  expect(lines).toHaveLength(23 + 1)
  expect(lines.filter((l) => l.includes(",refused,"))).toHaveLength(3)
})

test("reads older entries a page at a time, merging every realm's in order", async ({ page }) => {
  // Ten to a page: every realm's record has more than its first.
  await page.route("**/api/guardian/realms/*/renewals/history?*", async (route) => {
    const url = new URL(route.request().url())
    url.searchParams.set("limit", "10")
    await route.continue({ url: url.toString() })
  })
  await page.goto("/protect/renewals")

  const older = page.getByRole("button", { name: "Read older" })
  const entries = async () => Number((await page.getByText(/^\d+ entries · newest first$/).textContent())!.split(" ")[0])
  await expect(older).toBeVisible()
  await expect(page.getByText("Older entries are on the record, past what has been read.")).toBeVisible()
  let read = await entries()
  expect(read).toBeLessThan(71)
  // Merged only down to the oldest entry read of a realm with more: newest first throughout.
  await expect(tableRows(page).first()).toContainText("23 Sep 04:02")

  while (read < 71) {
    await older.click()
    await expect.poll(entries).toBeGreaterThan(read)
    read = await entries()
  }
  await expect(page.getByText("71 entries · newest first")).toBeVisible()
  await expect(older).toHaveCount(0)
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
