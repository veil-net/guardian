import { readFile } from "node:fs/promises"

import { asRole, chooseRealm, expect, nodeSheet, tableRows, test } from "./fixtures"

test.beforeEach(async ({ page }) => {
  await page.goto("/protect/renewals")
})

test("lists the record newest first, twenty to a page", async ({ page }) => {
  await expect(page.getByText("Showing 1–20 of 71")).toBeVisible()
  await expect(page.getByText("Newest first · all realms")).toBeVisible()
  await expect(tableRows(page)).toHaveCount(20)
  await expect(tableRows(page).first()).toContainText("23 Sep 04:02")
  await expect(tableRows(page).first()).toContainText("node is revoked")
  // Every page of every realm's record is read: there is nothing older.
  await expect(page.getByRole("button", { name: "Load older" })).toHaveCount(0)
})

test("filters by outcome and realm, kept in the address", async ({ page }) => {
  await page.getByRole("tab", { name: "Refused" }).click()
  await expect(tableRows(page)).toHaveCount(4)
  await expect(tableRows(page).filter({ hasText: "token belongs to this node but names anchor" })).toHaveCount(1)
  await expect(page).toHaveURL(/\/protect\/renewals\?outcome=refused$/)

  await chooseRealm(page, "field")
  await expect(page).toHaveURL(/\/protect\/renewals\?outcome=refused&realm=field$/)
  await expect(tableRows(page)).toHaveCount(3)
  await page.reload()
  await expect(page.getByRole("tab", { name: "Refused" })).toHaveAttribute("aria-selected", "true")
  await expect(tableRows(page)).toHaveCount(3)

  await page.getByRole("tab", { name: "Renewed" }).click()
  await chooseRealm(page, "all")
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
  await chooseRealm(page, "field")
  await expect(page.getByText("Showing 1–20 of 23")).toBeVisible()
  await expect(page.getByText("Newest first · field")).toBeVisible()
  await page.getByRole("tab", { name: "Refused" }).click()
  await expect(page.getByText("Showing 1–3 of 3")).toBeVisible()
  const link = page.getByRole("link", { name: "Export CSV" })
  await expect(link).toHaveAttribute("href", "/api/guardian/realms/field/renewals/history.csv?")
  const [download] = await Promise.all([page.waitForEvent("download"), link.click()])
  // Up to today, by the fixtures' clock as by the API's.
  expect(download.suggestedFilename()).toBe("renewals-field-start-to-2026-09-23.csv")
  const lines = (await readFile((await download.path())!, "utf8")).trim().split(/\r?\n/)
  expect(lines[0]).toBe("at,node_id,node,outcome,reason,source_addr,presented_anchor_id")
  expect(lines).toHaveLength(23 + 1)
  expect(lines.filter((l) => l.includes(",refused,"))).toHaveLength(3)
})

test("a realm's records are saved under its name as the API puts it in a file name", async ({ page, baseURL }) => {
  // The page has its fleet, so the requests below are made of the same one.
  await expect(page.getByText("Showing 1–20 of 71")).toBeVisible()
  // Its last character a separator: the API's slug leaves no dash at the end.
  const minted = await page.request.post("/api/guardian/realms", {
    headers: { origin: new URL(baseURL!).origin },
    data: { name: "night_ops_", cidr: "10.40.0.0/24" },
  })
  expect(minted.ok()).toBe(true)
  const realm = encodeURIComponent(((await minted.json()) as { id: string }).id)
  for (const [path, file] of [
    [`/api/guardian/realms/${realm}/renewals/history.csv?`, "renewals-night-ops-start-to-2026-09-23.csv"],
    [`/api/guardian/realms/${realm}/control-events.csv?`, "control-events-night-ops-start-to-2026-09-23.csv"],
  ]) {
    const answer = await page.request.get(path)
    expect(answer.headers()["content-disposition"], path).toBe(`attachment; filename="${file}"`)
  }
})

test("reads older entries a page at a time, merging every realm's in order", async ({ page }) => {
  // Ten to a page: every realm's record has more than its first.
  await page.route("**/api/guardian/realms/*/renewals/history?*", async (route) => {
    const url = new URL(route.request().url())
    url.searchParams.set("limit", "10")
    await route.continue({ url: url.toString() })
  })
  await page.goto("/protect/renewals")

  const older = page.getByRole("button", { name: "Load older" })
  const entries = async () => Number((await page.getByText(/^Showing \d+–\d+ of \d+$/).textContent())!.split(" ").at(-1))
  await expect(older).toBeVisible()
  await expect(page.getByText("Older entries are available.")).toBeVisible()
  let read = await entries()
  expect(read).toBeLessThan(71)
  // Merged only down to the oldest entry read of a realm with more: newest first throughout.
  await expect(tableRows(page).first()).toContainText("23 Sep 04:02")

  while (read < 71) {
    await older.click()
    await expect.poll(entries).toBeGreaterThan(read)
    read = await entries()
  }
  await expect(page.getByText("Showing 1–20 of 71")).toBeVisible()
  await expect(older).toHaveCount(0)
})

test("a realm in scope reads that realm's record alone", async ({ page }) => {
  const asked: string[] = []
  page.on("request", (r) => {
    const path = new URL(r.url()).pathname
    if (path.endsWith("/renewals/history")) asked.push(path)
  })
  await page.goto("/protect/renewals?realm=office")
  await expect(page.getByText(/^Showing \d+–\d+ of \d+$/)).toBeVisible()
  expect([...new Set(asked)]).toEqual(["/api/guardian/realms/office/renewals/history"])
})

test("Load older reads the next page of the realm the record stops at, and no other", async ({ page }) => {
  // Ten to a page: every realm's record has more than its first.
  await page.route("**/api/guardian/realms/*/renewals/history?*", async (route) => {
    const url = new URL(route.request().url())
    url.searchParams.set("limit", "10")
    await route.continue({ url: url.toString() })
  })
  await page.goto("/protect/renewals")
  const older = page.getByRole("button", { name: "Load older" })
  await expect(older).toBeVisible()
  const pages: string[] = []
  page.on("request", (r) => {
    if (new URL(r.url()).searchParams.has("cursor")) pages.push(new URL(r.url()).pathname)
  })
  await older.click()
  await expect.poll(() => pages.length).toBeGreaterThan(0)
  await expect(older).toBeEnabled()
  expect(pages).toHaveLength(1)
})

test("searches the record, and a node name opens that node", async ({ page }) => {
  await page.getByRole("searchbox", { name: "Search renewals" }).fill("names anchor")
  await expect(page.getByRole("tab", { name: "Refused 1" })).toBeVisible()
  await page.getByRole("searchbox", { name: "Search renewals" }).fill("")
  await page.getByRole("button", { name: /rugged-05/ }).first().click()
  await expect(nodeSheet(page, "rugged-05")).toContainText("Reported lost in transit.")
})

test("the last day at a glance, and each outcome as a dot and its word", async ({ page }) => {
  const day = page.getByRole("region", { name: "Last 24 hours" })
  await expect(day).toContainText("Renewed · 24 h301")
  await expect(day).toContainText("Refused · 24 h4")
  await expect(day).toContainText("Latest refusalrugged-05")
  await expect(day).toContainText("node is revoked")
  await expect(day.getByRole("img", { name: /^Renewals by hour over the last 24 hours: 301 renewed, .*; 4 refused, at / })).toBeVisible()
  await expect(tableRows(page).first().locator("td").nth(2)).toHaveText("Refused")
  // The refused figure leads to them.
  await day.getByRole("button", { name: "Show refused" }).click()
  await expect(page).toHaveURL(/\/protect\/renewals\?outcome=refused$/)
  await expect(tableRows(page)).toHaveCount(4)
})

test("a user is told the record is an auditor's, with no figures from it", async ({ page }) => {
  await asRole(page, "user")
  // Leave the admin's page first, so its poll is not counted as the user's.
  await page.goto("about:blank")
  const asked: string[] = []
  page.on("request", (r) => asked.push(new URL(r.url()).pathname))
  await page.goto("/protect/renewals")
  await expect(page.getByText("Manager role required")).toBeVisible()
  await expect(page.getByRole("region", { name: "Last 24 hours" })).toHaveCount(0)
  expect(asked.filter((p) => p.startsWith("/api/guardian/") && p.includes("/renewals"))).toEqual([])
})
