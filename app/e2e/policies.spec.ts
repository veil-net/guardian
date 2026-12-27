import { asRole, dialog, expect, isMobile, test, toast } from "./fixtures"

test("admin manages network rules in evaluation order, resolves shadowing, deletes with confirm, runs simulator, and saves controls @desktop", async ({
  page,
}) => {
  await page.goto("/network/policies")
  await expect(page.getByRole("heading", { level: 1, name: "Network policies" })).toBeVisible()
  await expect(page.getByRole("tab", { name: /Active defense/ })).toHaveCount(0)

  const rulesTable = page.getByRole("table")
  const rows = rulesTable.locator("tbody tr")
  await expect(rows.nth(0)).toContainText("#1")
  await expect(rows.nth(0)).toContainText("Block legacy telnet")
  await expect(rows.nth(1)).toContainText("#2")
  await expect(rows.nth(1)).toContainText("Allow ops HTTPS")
  await expect(rulesTable.getByText("Allow finance DB")).toBeVisible()
  await expect(rulesTable.getByText("Compartment: finance-core")).toBeVisible()
  await expect(rulesTable.getByText(/Shadowed by #2/)).toBeVisible()

  await page.getByRole("button", { name: "Test access" }).click()
  const sim = dialog(page, "Test access")
  await expect(sim).toBeVisible()
  await sim.getByRole("button", { name: "Run test" }).click()
  await expect(sim.getByText("Verdict")).toBeVisible()
  await expect(sim.getByText("Allow", { exact: true })).toBeVisible()
  await expect(sim.getByText(/Matched rule allow-ops-web \(priority 100\)/)).toBeVisible()
  await sim.getByRole("button", { name: "Close" }).first().click()

  await rulesTable.getByRole("button", { name: /Move above #2/ }).click()
  await expect(toast(page, "Rules published across realm")).toBeVisible()
  await expect(rulesTable.locator("tbody tr").nth(0)).toContainText("priority 200")
  await expect(rulesTable.locator("tbody tr").nth(1)).toContainText("Legacy HTTPS allow")
  await expect(rulesTable.locator("tbody tr").nth(1)).toContainText("priority 150")
  await expect(rulesTable.locator("tbody tr").nth(1)).not.toContainText("Shadowed by")
  await expect(rulesTable.locator("tbody tr").nth(2)).toContainText("Allow ops HTTPS")
  await expect(rulesTable.locator("tbody tr").nth(2)).toContainText("Shadowed by #2")

  await page.getByRole("button", { name: "New access rule" }).click()
  const editor = dialog(page, "New access rule")
  await editor.getByLabel("Name").fill("Allow monitoring")
  await editor.getByLabel("Port (blank = any)").fill("9100")
  await editor.getByRole("button", { name: "Save rule" }).click()
  await expect(rulesTable.getByText("Allow monitoring")).toBeVisible()

  await rulesTable.getByRole("button", { name: "Remove Allow monitoring" }).click()
  const confirmDel = dialog(page, "Remove access rule")
  await expect(confirmDel).toContainText("Allow monitoring")
  await confirmDel.getByRole("button", { name: "Remove rule" }).click()
  await expect(rulesTable.getByText("Allow monitoring")).toHaveCount(0)

  await page.getByRole("tab", { name: /Routing, limits, encryption & DNS/ }).click()
  const tlsSelect = page.getByLabel("Minimum TLS version")
  await expect(tlsSelect).toHaveValue("772")
  await tlsSelect.selectOption("771")
  await page.getByRole("button", { name: "Save encryption rules" }).click()
  await expect(toast(page, "Encryption rules saved")).toBeVisible()

  await page.goto("/network/policies?realm=field")
  await page.getByRole("tab", { name: /Routing, limits, encryption & DNS/ }).click()
  await expect(page.getByLabel("Minimum TLS version")).toHaveValue("772")

  await page.goto("/network/policies?realm=office")
  await page.getByRole("tab", { name: /Routing, limits, encryption & DNS/ }).click()
  await expect(page.getByLabel("Minimum TLS version")).toHaveValue("771")
})

test("auditor reads Network policies with redacted compartments and zero write buttons @desktop", async ({ page }) => {
  await asRole(page, "auditor")
  await page.goto("/network/policies")
  await expect(page.getByRole("heading", { level: 1, name: "Network policies" })).toBeVisible()
  const rulesTable = page.getByRole("table")
  await expect(rulesTable.getByText("Compartment (redacted)")).toBeVisible()
  await expect(page.getByText("finance-core")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "New access rule" })).toHaveCount(0)
  await expect(page.getByText("Read-only")).toBeVisible()

  await page.getByRole("tab", { name: /Routing, limits, encryption & DNS/ }).click()
  await expect(page.getByText("Compartment selectors redacted")).toBeVisible()
  await expect(page.getByText("au-sovereign")).toHaveCount(0)
})

test("mobile shows Network policies and auditor can navigate to Temporary access @mobile", async ({ page }) => {
  test.skip(!isMobile(page), "mobile layout and auditor product-pages card")
  await page.goto("/network/policies")
  await expect(page.getByRole("heading", { level: 1, name: "Network policies" })).toBeVisible()
  const noOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth <= document.documentElement.clientWidth
  )
  expect(noOverflow).toBe(true)

  await asRole(page, "auditor")
  await page.goto("/network/policies")
  const nav = page.getByRole("navigation", { name: "Network pages" })
  await expect(nav).toBeVisible()
  await nav.getByRole("link", { name: "Temporary access" }).click()
  await expect(page).toHaveURL(/\/network\/jit/)
  await expect(page.getByRole("heading", { level: 1, name: "Temporary access" })).toBeVisible()
})
