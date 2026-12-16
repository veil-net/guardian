import { readFile } from "node:fs/promises"

import { asRole, dialog, expect, expectNoOverlay, isMobile, nodeSheet, tableRows, test } from "./fixtures"

const realm = (form: import("@playwright/test").Locator, name: string) =>
  form.getByRole("radio", { name: new RegExp(`^${name}`) })

test("Discover commissions an observer: no anchor, no overlay address, and conflux observe", async ({ page }) => {
  await page.goto("/discover/observers")
  await expect(page.getByRole("heading", { name: "Observers", level: 1 })).toBeVisible()
  await page.getByRole("button", { name: "Commission observer" }).click()
  const form = dialog(page, "Commission observer")
  await expect(form.getByText("Step 1 of 3")).toBeVisible()
  // A genesis node seeds the tree and runs an anchor: only sub-realms are offered.
  await expect(realm(form, "office")).toBeChecked()
  await expect(form.getByRole("radio", { name: /^guardian/ })).toHaveCount(0)
  await form.getByRole("button", { name: "Next" }).click()
  // Nothing about the overlay is asked: no shape, no compartments, no address.
  await expect(form.getByLabel("Name", { exact: true })).toBeFocused()
  await expect(form.getByLabel("Compartments", { exact: true })).toHaveCount(0)
  await expect(form.getByLabel(/Overlay address/)).toHaveCount(0)
  await form.getByLabel("Name", { exact: true }).fill("scan-02")
  await form.getByRole("button", { name: "Next" }).click()
  await expect(form).toContainText("Observer only")

  const [sent] = await Promise.all([
    page.waitForRequest((r) => r.url().endsWith("/realms/office/nodes") && r.method() === "POST"),
    form.getByRole("button", { name: "Commission and sign" }).click(),
  ])
  expect(sent.postDataJSON()).toEqual({ name: "scan-02", observer: true, flows: true })

  const manifest = dialog(page, "scan-02 commissioned")
  await expect(manifest).toContainText("sudo conflux enrol --manifest scan-02.b64")
  await expect(manifest).toContainText("sudo conflux observe --yes")
  await expect(manifest).not.toContainText("conflux up")
  await expect(manifest).toContainText("no anchor and no overlay address")
  // Anchor captures on Linux, macOS and Windows: no BSD build is offered for an observer (U11).
  // The release is read as the dialog opens: wait for its builds before reading them.
  const options = manifest.getByLabel("Platform").locator("option")
  await expect(options.first()).toBeAttached()
  await expect(options.filter({ hasText: /BSD/ })).toHaveCount(0)

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    manifest.getByRole("button", { name: "Download scan-02.b64" }).click(),
  ])
  const doc = JSON.parse(Buffer.from(await readFile((await download.path())!, "utf8"), "base64").toString())
  // The manifest keeps its shape: an observer's simply has no ipv4, as a gateway's has none.
  expect(doc).toMatchObject({ formatVersion: 1, kind: "anchor", renewalAuth: "node-secret" })
  expect(doc).not.toHaveProperty("ipv4")
  expect(doc).not.toHaveProperty("gateway")

  await manifest.getByRole("button", { name: "Done" }).click()
  await expectNoOverlay(page)
  await page.getByRole("tab", { name: /^Observer only/ }).click()
  await expect(tableRows(page)).toHaveCount(1)
  await expect(tableRows(page)).toContainText("scan-02")
  // A phone lists the rows to tap; a wide screen has the table.
  const row = isMobile(page)
    ? page.getByRole("list", { name: "Observers" }).getByRole("button").filter({ hasText: "scan-02" })
    : tableRows(page).getByRole("button", { name: "scan-02" })
  await row.click()
  const sheet = nodeSheet(page, "scan-02")
  await expect(sheet).toContainText("Observer only")
  await expect(sheet).toContainText("None · observer only")
})

test("the observers list every machine whose flows feed the inventory, and nothing else", async ({ page }) => {
  await page.goto("/discover/observers")
  // ws-ops-04 and bench-3 record no flows; genesis nodes observe beside their anchor.
  await page.getByRole("searchbox", { name: "Search observers" }).fill("ws-ops")
  await expect(tableRows(page)).toHaveCount(3)
  await expect(tableRows(page).filter({ hasText: "ws-ops-04" })).toHaveCount(0)
  await expect(tableRows(page).first()).toContainText("Overlay node")
})

test("Protect's dialog is unchanged: it never commissions an observer", async ({ page }) => {
  await page.goto("/protect/nodes")
  await page.getByRole("button", { name: "Commission node" }).click()
  const form = dialog(page, "Commission node")
  await expect(form.getByText("Step 1 of 4")).toBeVisible()
  await form.getByRole("button", { name: "Next" }).click()
  await expect(form.getByRole("radio", { name: /^Standard member/ })).toBeChecked()
  await expect(form.getByRole("radio", { name: /observer/i })).toHaveCount(0)
})

test("a user has no Observers page, and is told why at its address", async ({ page }) => {
  await asRole(page, "user")
  await page.goto("/discover/observers")
  await expect(page.getByText("Auditor or Manager role required")).toBeVisible()
  await expect(page.getByRole("button", { name: "Commission observer" })).toHaveCount(0)
})

test("an auditor reads the observers, and commissions none (U15)", async ({ page }) => {
  await asRole(page, "auditor")
  await page.goto("/discover/observers?realm=office")
  await expect(page.getByRole("heading", { name: "Observers", level: 1 })).toBeVisible()
  await expect(page.getByRole("button", { name: /^Open gateway-1/ }).filter({ visible: true })).toHaveCount(1)
  await expect(page.getByRole("button", { name: "Commission observer" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "New sub-realm" })).toHaveCount(0)
})
