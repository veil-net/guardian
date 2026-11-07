import { dialog, expect, expectNoOverlay, nodeSheet, tableRows, test, toast } from "./fixtures"

test.beforeEach(async ({ page }) => {
  await page.goto("/protect/machines")
})

test("search matches name, address and AnchorID, and says when nothing does", async ({ page }) => {
  const search = page.getByRole("searchbox", { name: "Search nodes" })
  await search.fill("rugged")
  await expect(tableRows(page)).toHaveCount(5)
  await search.fill("10.20.0.50")
  await expect(tableRows(page)).toHaveCount(1)
  await expect(tableRows(page)).toContainText("gateway-2")
  await search.fill("zzz-no-such-node")
  await expect(page.getByText("No node matches.")).toBeVisible()
  await page.getByRole("button", { name: "Clear filters" }).click()
  await expect(search).toHaveValue("")
  await expect(tableRows(page)).toHaveCount(10)
})

test("a realm narrows the list and its counts", async ({ page }) => {
  await page.getByRole("combobox", { name: "Realm" }).selectOption("field")
  await expect(page.getByRole("tab", { name: "All 6" })).toHaveAttribute("aria-selected", "true")
  await expect(tableRows(page)).toHaveCount(6)
  await expect(tableRows(page).first()).toContainText("field")
})

test("refresh reads the fleet again, and says when", async ({ page }) => {
  const toolbar = page.getByRole("button", { name: "Refresh nodes" })
  await expect(page.getByText("Updated just now")).toBeVisible()
  const [asked] = await Promise.all([
    page.waitForRequest((r) => r.url().endsWith("/realms/office/nodes") && r.method() === "GET"),
    toolbar.click(),
  ])
  expect(asked).toBeTruthy()
  await expect(toolbar).toBeEnabled()
})

test("filters carry counts and are reachable by keyboard", async ({ page }) => {
  const filters = page.getByRole("tablist", { name: "Filter nodes" })
  await expect(filters.getByRole("tab", { name: "All 18" })).toHaveAttribute("aria-selected", "true")
  await filters.getByRole("tab", { name: "Genesis 3" }).click()
  await expect(tableRows(page)).toHaveCount(3)
  await page.keyboard.press("ArrowRight")
  await page.keyboard.press("Enter")
  await expect(filters.getByRole("tab", { name: "Member 15" })).toHaveAttribute("aria-selected", "true")
  await filters.getByRole("tab", { name: "Revoked 1" }).click()
  await expect(tableRows(page)).toHaveCount(1)
  await expect(tableRows(page)).toContainText("revoked")
})

test("pages ten at a time, or more on request", async ({ page }) => {
  await expect(tableRows(page)).toHaveCount(10)
  await expect(page.getByText("Showing 1–10 of 18")).toBeVisible()
  await page.getByRole("button", { name: "Next page" }).click()
  await expect(tableRows(page)).toHaveCount(8)
  await expect(page.getByRole("button", { name: "Next page" })).toBeDisabled()
  await page.getByRole("combobox", { name: "Rows" }).selectOption("20")
  await expect(tableRows(page)).toHaveCount(18)
  // A new search starts from the first page again.
  await page.getByRole("combobox", { name: "Rows" }).selectOption("10")
  await page.getByRole("button", { name: "2", exact: true }).click()
  await page.getByRole("searchbox", { name: "Search nodes" }).fill("o")
  await expect(page.getByText(/Showing 1–/)).toBeVisible()
})

test("a row opens its node by pointer or keyboard, and Escape closes it", async ({ page }) => {
  await page.getByRole("button", { name: "Open gateway-1" }).click()
  const sheet = nodeSheet(page, "gateway-1")
  await expect(sheet).toBeVisible()
  await expect(sheet).toContainText("conflux up --subnet 192.168.20.0/24")
  await expect(sheet.getByRole("tab", { name: "Metrics" })).toHaveAttribute("aria-selected", "true")
  await expect(sheet.getByRole("region", { name: "Connectivity" }).getByText("Connections")).toBeVisible()
  await expect(sheet.getByText("Last renewal")).toBeVisible()
  await page.keyboard.press("Escape")
  await expectNoOverlay(page)
  await expect(page.getByRole("button", { name: "Open gateway-1" })).toBeFocused()

  await page.getByRole("button", { name: "Open genesis-2" }).focus()
  await page.keyboard.press("Enter")
  await expect(nodeSheet(page, "genesis-2")).toContainText("gen2.example.gov:4700")
})

test("a node that exports nothing is still read in-band", async ({ page }) => {
  await page.getByRole("searchbox", { name: "Search nodes" }).fill("bench-3")
  await page.getByRole("button", { name: "Open bench-3" }).click()
  const sheet = nodeSheet(page, "bench-3")
  await expect(sheet).toContainText("In-band · answered")
  await expect(sheet.getByText("Uptime")).toBeVisible()
})

test.describe("revoking", () => {
  test("waits for the node's name, then stops renewing it", async ({ page }) => {
    await page.getByRole("button", { name: "Open ws-ops-03" }).click()
    const sheet = nodeSheet(page, "ws-ops-03")
    await sheet.getByRole("button", { name: "Revoke" }).click()

    const confirm = dialog(page, "Revoke ws-ops-03?")
    const stop = confirm.getByRole("button", { name: "Stop renewing" })
    await expect(confirm).toContainText("keeps its current credential until 27 Sep 2026")
    await expect(stop).toBeDisabled()
    await confirm.getByLabel(/to confirm/).fill("ws-ops-0")
    await expect(stop).toBeDisabled()
    await confirm.getByLabel(/to confirm/).fill("ws-ops-03")
    await stop.click()

    await expect(toast(page, "ws-ops-03 revoked")).toBeVisible()
    await expect(confirm).toBeHidden()
    await expect(sheet.getByText("revoked", { exact: true })).toBeVisible()
    await expect(sheet.getByRole("button", { name: "Revoke" })).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(page.getByRole("tab", { name: "Revoked 2" })).toBeVisible()
  })

  test("cancelling leaves the node alone", async ({ page }) => {
    await page.getByRole("button", { name: "Open ws-ops-02" }).click()
    await nodeSheet(page, "ws-ops-02").getByRole("button", { name: "Revoke" }).click()
    await dialog(page, "Revoke ws-ops-02?").getByRole("button", { name: "Cancel" }).click()
    await expect(dialog(page, "Revoke ws-ops-02?")).toBeHidden()
    await expect(nodeSheet(page, "ws-ops-02").getByRole("button", { name: "Revoke" })).toBeVisible()
  })
})

test("the manifest can be downloaded again for a rebuilt machine", async ({ page }) => {
  await page.getByRole("button", { name: "Open gateway-2" }).click()
  await nodeSheet(page, "gateway-2").getByRole("button", { name: "Download manifest again" }).click()
  const manifest = dialog(page, "Manifest for gateway-2")
  await expect(manifest).toContainText("Every fetch is logged.")
  const [download] = await Promise.all([page.waitForEvent("download"), manifest.getByRole("button", { name: /Download gateway-2\.b64/ }).click()])
  expect(download.suggestedFilename()).toBe("gateway-2.b64")
})
