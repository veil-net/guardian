import { expect, nodeSheet, tableRows, test } from "./fixtures"

test.beforeEach(async ({ page }) => {
  await page.goto("/protect/telemetry")
})

test("the overview reports the guardian realm and draws its charts", async ({ page }) => {
  await expect(page.getByLabel("Realm")).toHaveValue("g")
  await expect(page.getByText("3 / 3")).toBeVisible()
  // The realm's last hour from Prometheus: connections, and relay circuits dashed.
  await expect(page.locator("[data-slot=chart] .recharts-line")).toHaveCount(2)
  for (const n of ["genesis-1", "genesis-2", "genesis-3"]) {
    await expect(page.locator("[data-slot=card]").filter({ hasText: "Relay load" }).getByText(n)).toBeVisible()
  }
})

test("switching overlay realm re-joins what its nodes report", async ({ page }) => {
  await page.getByLabel("Realm").selectOption("office")
  await expect(page.getByText("5 / 6")).toBeVisible()
  await expect(page.getByText("No genesis node in this view.")).toBeVisible()
})

test("the nodes view shows each node's gauges, and a silent one as silent", async ({ page }) => {
  await page.getByRole("tab", { name: "Nodes" }).click()
  await page.getByLabel("Realm").selectOption("office")
  await expect(tableRows(page)).toHaveCount(6)
  const silent = tableRows(page).filter({ hasText: "ws-ops-03" })
  await expect(silent).toContainText("not heard from")
  await expect(silent).not.toContainText("1380")
  // Read in-band by the realm's admin node, with its uptime beside it.
  await expect(tableRows(page).filter({ hasText: "gateway-1" })).toContainText("in-band")
  await page.getByRole("tablist", { name: "Filter by reporting" }).getByRole("tab", { name: /^Silent/ }).click()
  await expect(tableRows(page)).toHaveCount(1)
  await page.getByRole("tablist", { name: "Filter by reporting" }).getByRole("tab", { name: /^All/ }).click()
  await page.getByRole("button", { name: /^Open gateway-1/ }).click()
  await expect(nodeSheet(page, "gateway-1")).toBeVisible()
})
