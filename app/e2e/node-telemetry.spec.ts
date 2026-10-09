import { expect, nodeSheet, test } from "./fixtures"

/**
 * A node's telemetry in full, in its panel: the observer's last in-band answer,
 * its OTLP history, and its flows — opened from the Telemetry page on the first.
 */
test.beforeEach(async ({ page }) => {
  await page.goto("/telemetry")
  await page.getByRole("tab", { name: "Nodes" }).click()
  await page.getByRole("button", { name: "Open genesis-1" }).click()
})

test("opens on the node's in-band answer, every sample grouped", async ({ page }) => {
  const sheet = nodeSheet(page, "genesis-1")
  await expect(sheet.getByText("Answered", { exact: false })).toBeVisible()
  await expect(sheet.getByText("Uptime")).toBeVisible()
  // Grouped, and counters said to run from the anchor's start.
  await expect(sheet.getByText("Traffic", { exact: true })).toBeVisible()
  await expect(sheet.getByText("since this anchor started").first()).toBeVisible()
  // Latency as observations, not as a bar.
  await expect(sheet.getByRole("cell", { name: "RTT seconds" })).toBeVisible()
})

test("draws its OTLP history one measure per chart, over a chosen range", async ({ page }) => {
  const sheet = nodeSheet(page, "genesis-1")
  await sheet.getByRole("tab", { name: "OTLP" }).click()
  await expect(sheet.getByText("Messages", { exact: true })).toBeVisible()
  await expect(sheet.locator(".recharts-line").first()).toBeVisible()
  // A metric with nothing in the range is named, not drawn.
  await expect(sheet.getByText(/Nothing in this range: Peers isolated/)).toBeVisible()

  await sheet.getByRole("tab", { name: "24h" }).click()
  await expect(sheet.getByText("Messages", { exact: true })).toBeVisible()
})

test("lists its flows in a table of their own", async ({ page }) => {
  const sheet = nodeSheet(page, "genesis-1")
  await sheet.getByRole("tab", { name: "Flows" }).click()
  const rows = sheet.getByRole("row")
  await expect(rows.filter({ hasText: "genesis-2" }).first()).toBeVisible()
  // ICMPv6 carries its message in the port: 32768 is an echo request.
  await expect(rows.filter({ hasText: "icmpv6" }).first()).toContainText("echo request")
  await expect(sheet.getByText("Relayed for others")).toBeVisible()
})
