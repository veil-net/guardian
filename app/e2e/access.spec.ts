import type { Page } from "@playwright/test"

import { asRole, cliMode, dialog, expect, expectScope, test, toast } from "./fixtures"

/**
 * Access, one realm at a time: where each machine sits and who can reach whom
 * (an admin's), the blocks in force, the networks last served from here, and
 * the control record (an auditor's and up), with the CLI's credential where
 * console control is off.
 */
const card = (page: Page, title: string) =>
  page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: new RegExp(`^${title}( About| How|$)`) }) })
const grid = (page: Page, realm: string) => page.getByRole("table", { name: `Nodes in ${realm} that can exchange data` })

test("opens on the first sub-realm, with every active machine's compartments in the grid", async ({ page }) => {
  await page.goto("/protect/access")
  // The top bar's scope is every realm: Access reads one, the first sub-realm, and its line says which.
  await expectScope(page, "all")
  await expect(page.getByText("Compartments, blocks and control orders for nodes in office.")).toBeVisible()
  await expect(page.getByText("Control from this console")).toBeVisible()
  const glance = page.getByRole("region", { name: "Access in office at a glance" })
  await expect(glance.getByRole("group", { name: "Compartments" })).toContainText("1compartment · 6 nodes")
  await expect(glance.getByRole("group", { name: "Reachability" })).toContainText("15of 15 pairs can exchange data")
  const compartments = card(page, "Compartments and reachability")
  await expect(compartments).toContainText("6 nodes in 1 compartment · all can reach each other")
  await expect(compartments.locator("tbody tr")).toHaveCount(6)
  // Six machines, all in office: every one reaches every other.
  await expect(grid(page, "office").getByRole("row")).toHaveCount(7)
  await expect(grid(page, "office").getByText("cannot exchange data")).toHaveCount(0)
})

test("an admin moves a machine in place, and the grid follows", async ({ page }) => {
  await page.goto("/protect/access?realm=office")
  const compartments = card(page, "Compartments and reachability")
  await compartments.getByRole("button", { name: "Edit compartments of ws-ops-02" }).click()
  const form = compartments.getByRole("form", { name: "Edit compartments of ws-ops-02" })
  await expect(form.getByLabel("Compartments", { exact: true })).toHaveValue("office")
  await form.getByLabel("Compartments", { exact: true }).fill("finance")
  // Before the move, the grid shows what it would do.
  await expect(compartments).toContainText("Preview: 5 pairs could no longer exchange data")
  await expect(grid(page, "office").getByText("cannot exchange data")).toHaveCount(10)
  await form.getByRole("button", { name: "Move" }).click()
  await expect(toast(page, /ws-ops-02 moved to finance/)).toBeVisible()
  await expect(compartments.locator("tbody tr").filter({ hasText: "ws-ops-02" })).toContainText(/financemoved/)

  // finance and office are kept apart: ws-ops-02 reaches none of the other five, and none reaches it.
  const row = grid(page, "office").getByRole("row", { name: /^Open ws-ops-02/ })
  await expect(row.getByText("cannot exchange data")).toHaveCount(5)
  await expect(grid(page, "office").getByText("cannot exchange data")).toHaveCount(10)
  await expect(compartments).toContainText("6 nodes in 2 compartments · 5 pairs cannot exchange data")

  // On record, as any move is.
  await expect(card(page, "Control activity").locator("tbody tr").first()).toContainText("r.okafor moved the compartments of ws-ops-02")
})

test("the blocks in force, lifted from here by an admin", async ({ page }) => {
  await page.goto("/protect/access?realm=field")
  const blocks = page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: /^Blocks( in force)?$/ }) })
  await expect(blocks).toContainText("rugged-05")
  await expect(blocks).toContainText("“Revoked rugged-05”")
  await blocks.getByRole("button", { name: "Unblock" }).click()
  await dialog(page, "Unblock rugged-05?").getByRole("button", { name: "Unblock rugged-05" }).click()
  await expect(toast(page, /rugged-05 unblocked/)).toBeVisible()
  await expect(blocks).toContainText("No nodes are blocked in field.")
})

test("the control record narrows by kind, searches, and exports whole as the API's CSV", async ({ page }) => {
  await page.goto("/protect/access?realm=field")
  const activity = card(page, "Control activity")
  await expect(activity.locator("tbody tr")).toHaveCount(1)
  await expect(activity.getByRole("link", { name: "Export CSV" })).toHaveAttribute("href", "/api/guardian/realms/field/control-events.csv?")
  const kind = activity.getByRole("combobox", { name: "Action" })
  await expect(kind.locator("option", { hasText: "Blocks" })).toHaveText("Blocks · 1")
  await kind.selectOption("moves")
  await expect(activity.getByText("No action matches.")).toBeVisible()
  await activity.getByRole("button", { name: "Clear filters" }).click()
  await expect(kind).toHaveValue("all")
  await expect(activity.locator("tbody tr")).toHaveCount(1)
})

test("what a machine was last told to serve from here, from the record", async ({ page }) => {
  await page.goto("/protect/nodes")
  await page.getByRole("button", { name: "Open gateway-1" }).click()
  const sheet = page.locator("[data-slot=sheet-content]")
  await sheet.getByRole("button", { name: "Edit networks" }).click()
  await sheet.getByRole("form", { name: "Edit networks" }).getByLabel("Serve").fill("eth1")
  await sheet.getByRole("form", { name: "Edit networks" }).getByRole("button", { name: "Serve these" }).click()
  await expect(toast(page, "gateway-1 serves 192.168.20.0/24 to office.")).toBeVisible()
  await page.keyboard.press("Escape")

  await page.goto("/protect/access?realm=office")
  const served = card(page, "Networks served")
  await expect(served.getByRole("listitem").filter({ hasText: "gateway-1" })).toContainText("192.168.20.0/24")
  await expect(served).toContainText("r.okafor")
})

test("a manager sees no compartments: they are an admin's to read", async ({ page }) => {
  await asRole(page, "manager")
  await page.goto("/protect/access?realm=office")
  await expect(page.getByRole("heading", { level: 1, name: "Access" })).toBeVisible()
  await expect(card(page, "Compartments and reachability")).toHaveCount(0)
  await expect(page.getByRole("region", { name: "Access in office at a glance" }).getByRole("group", { name: "Compartments" })).toHaveCount(0)
  await expect(card(page, "Control activity")).toBeVisible()
})

test("a user sees the blocks in force, and nothing an auditor's", async ({ page }) => {
  const asked: string[] = []
  page.on("request", (r) => asked.push(new URL(r.url()).pathname))
  await asRole(page, "user")
  await page.goto("/protect/access?realm=field")
  const blocks = page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: /^Blocks( in force)?$/ }) })
  await expect(blocks).toContainText("rugged-05")
  await expect(blocks.getByRole("button", { name: "Unblock" })).toHaveCount(0)
  await expect(card(page, "Control activity")).toHaveCount(0)
  await expect(card(page, "Networks served")).toHaveCount(0)
  expect(asked.filter((p) => p.startsWith("/api/guardian/") && /\/(control-events|compartments)$/.test(p))).toEqual([])
})

test.describe("with console control off", () => {
  test.beforeEach(async ({ page }) => cliMode(page))

  test("the credential to act from the CLI is offered here, and nothing moves in place", async ({ page }) => {
    await page.goto("/protect/access?realm=office")
    await expect(page.getByText("Control from the CLI", { exact: true }).first()).toBeVisible()
    await expect(page.getByRole("button", { name: /^Edit compartments of/ })).toHaveCount(0)
    await page.getByRole("button", { name: "Issue control credential" }).click()
    await expect(dialog(page, "Control credential for office")).toBeVisible()
  })
})
