import { dialog, expect, nodeSheet, tableRows, test, toast } from "./fixtures"

/**
 * Realm control in the console: an admin blocks and unblocks a machine through
 * its realm's admin node, the realm says what is in force, and every action is
 * on record. The fixture backend holds each to the API's rules.
 */

test("an admin blocks a node from its sheet, saying why, and the realm lists it", async ({ page }) => {
  await page.goto("/nodes")
  await page.getByRole("button", { name: "Open ws-ops-02" }).click()
  const sheet = nodeSheet(page, "ws-ops-02")
  await sheet.getByRole("button", { name: "Block", exact: true }).click()

  const form = dialog(page, "Block ws-ops-02?")
  await expect(form).toContainText("is not stopped and is told nothing")
  await form.getByRole("button", { name: "Block ws-ops-02" }).click()
  await expect(form.getByRole("alert")).toContainText("Say why")

  await form.getByLabel("Reason").fill("Laptop left in a taxi")
  await form.getByLabel("Ends").selectOption("For a day")
  await form.getByRole("button", { name: "Block ws-ops-02" }).click()

  await expect(toast(page, /ws-ops-02 blocked · reached \d+ members/)).toBeVisible()
  await expect(form).toBeHidden()
  await expect(sheet.getByText("blocked", { exact: true })).toBeVisible()
  await expect(sheet).toContainText("“Laptop left in a taxi”")
  await expect(sheet.getByRole("button", { name: "Unblock" })).toBeVisible()
  await page.keyboard.press("Escape")

  const filters = page.getByRole("tablist", { name: "Filter nodes" })
  await filters.getByRole("tab", { name: "Blocked 2" }).click()
  await expect(tableRows(page)).toHaveCount(2)
  await expect(tableRows(page).filter({ hasText: "ws-ops-02" })).toContainText("blocked")

  await page.goto("/realms/office")
  const blocks = page.locator("[data-slot=card]").filter({ has: page.getByText("Blocks", { exact: true }) })
  await expect(blocks).toContainText("ws-ops-02")
  await expect(blocks).toContainText("“Laptop left in a taxi”")
})

test("unblocking from the realm lets the machine back in", async ({ page }) => {
  await page.goto("/realms/field")
  const blocks = page.locator("[data-slot=card]").filter({ has: page.getByText("Blocks", { exact: true }) })
  await expect(blocks).toContainText("rugged-05")
  await blocks.getByRole("button", { name: "Unblock" }).click()

  const confirm = dialog(page, "Unblock rugged-05?")
  await expect(confirm).toContainText("It is still revoked")
  await confirm.getByRole("button", { name: "Unblock rugged-05" }).click()

  await expect(toast(page, /rugged-05 unblocked/)).toBeVisible()
  await expect(blocks).toContainText("No machine is shut out of this realm.")
})

test("revoking can block at once, rather than wait for the window", async ({ page }) => {
  await page.goto("/nodes")
  await page.getByRole("button", { name: "Open ws-ops-03" }).click()
  const sheet = nodeSheet(page, "ws-ops-03")
  await sheet.getByRole("button", { name: "Revoke" }).click()

  const confirm = dialog(page, "Revoke ws-ops-03?")
  await confirm.getByRole("checkbox", { name: "Also block it now" }).check()
  await confirm.getByLabel(/to confirm/).fill("ws-ops-03")
  await confirm.getByRole("button", { name: "Stop renewing and block" }).click()

  await expect(toast(page, /ws-ops-03 revoked and blocked/)).toBeVisible()
  await expect(sheet.getByText("revoked", { exact: true })).toBeVisible()
  await expect(sheet.getByText("blocked", { exact: true })).toBeVisible()
  // Revoked, and still an admin's to unblock.
  await expect(sheet.getByRole("button", { name: "Unblock" })).toBeVisible()
  await expect(sheet.getByRole("button", { name: "Revoke" })).toHaveCount(0)
})

test("blocking a genesis node says what it is", async ({ page }) => {
  await page.goto("/nodes")
  await page.getByRole("button", { name: "Open genesis-2" }).click()
  await nodeSheet(page, "genesis-2").getByRole("button", { name: "Block", exact: true }).click()
  await expect(dialog(page, "Block genesis-2?")).toContainText("genesis-2 is a genesis node")
})

test("every action is on record, newest first, for auditors", async ({ page }) => {
  await page.goto("/realms/field")
  const activity = page.locator("[data-slot=card]").filter({ has: page.getByText("Control activity", { exact: true }) })
  await expect(activity).toContainText("r.okafor blocked rugged-05")
  await expect(activity).toContainText("“Revoked rugged-05” · reached 4")

  const blocks = page.locator("[data-slot=card]").filter({ has: page.getByText("Blocks", { exact: true }) })
  await blocks.getByRole("button", { name: "Unblock" }).click()
  await dialog(page, "Unblock rugged-05?").getByRole("button", { name: "Unblock rugged-05" }).click()
  await expect(toast(page, /rugged-05 unblocked/)).toBeVisible()

  await expect(activity.locator("tbody tr").first()).toContainText("r.okafor unblocked rugged-05")
  await expect(activity.locator("tbody tr").first()).toContainText("done")
})
