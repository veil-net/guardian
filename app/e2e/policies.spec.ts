import { asRole, dialog, expect, test, toast } from "./fixtures"

test("admin manages network rules, resolves shadowing, runs simulator, and sees redirect/promote-to-block @desktop", async ({
  page,
}) => {
  await page.goto("/protect/policies")
  await expect(page.getByRole("heading", { level: 1, name: "Policies" })).toBeVisible()

  // Seeded office policy has a shadowed rule and a visible compartment label for admin
  const rulesTable = page.getByRole("table")
  await expect(rulesTable.getByText("Allow finance DB")).toBeVisible()
  await expect(rulesTable.getByText("Compartment: finance-core")).toBeVisible()
  await expect(rulesTable.getByText(/Shadowed by #1/)).toBeVisible()

  // Test access simulator runs against backend endpoint
  await page.getByRole("button", { name: "Test access" }).click()
  const sim = dialog(page, "Test access")
  await expect(sim).toBeVisible()
  await sim.getByRole("button", { name: "Run test" }).click()
  await expect(sim.getByText("Verdict")).toBeVisible()
  await sim.getByRole("button", { name: "Close" }).first().click()

  // Resolve shadowed rule with one click
  await rulesTable.getByRole("button", { name: /Move above #1/ }).click()
  await expect(toast(page, "Rules published across realm")).toBeVisible()

  // Add a new rule
  await page.getByRole("button", { name: "New access rule" }).click()
  const editor = dialog(page, "New access rule")
  await editor.getByLabel("Name").fill("Allow monitoring")
  await editor.getByLabel("Port (blank = any)").fill("9100")
  await editor.getByRole("button", { name: "Save rule" }).click()
  await expect(rulesTable.getByText("Allow monitoring")).toBeVisible()

  // Active defense tab shows promote-to-block ("Block node") for admin
  await page.getByRole("tab", { name: /Active defense & traps/ }).click()
  await expect(page.getByText("Slowdown on ws-ops-03")).toBeVisible()
  await expect(page.getByRole("button", { name: "Block node" })).toBeVisible()

  // Admin sees redirect option in wizard
  await page.getByRole("button", { name: "Add defense or trap" }).click()
  const wiz = dialog(page, "Add defense or trap")
  await expect(wiz.getByLabel("Protection type")).toContainText("Redirect to honeypot")
  await page.keyboard.press("Escape")
})

test("manager cannot see admin-only redirect or promote-to-block controls @desktop", async ({ page }) => {
  await asRole(page, "manager")
  await page.goto("/protect/policies")
  await expect(page.getByRole("heading", { level: 1, name: "Policies" })).toBeVisible()
  await page.getByRole("tab", { name: /Active defense & traps/ }).click()
  await expect(page.getByText("Slowdown on ws-ops-03")).toBeVisible()
  await expect(page.getByRole("button", { name: "Block node" })).toHaveCount(0)

  await page.getByRole("button", { name: "Add defense or trap" }).click()
  const wiz = dialog(page, "Add defense or trap")
  await expect(wiz.getByLabel("Protection type")).not.toContainText("Redirect to honeypot")
})

test("auditor reads Policies with redacted compartments and zero write buttons @desktop", async ({ page }) => {
  await asRole(page, "auditor")
  await page.goto("/protect/policies")
  await expect(page.getByRole("heading", { level: 1, name: "Policies" })).toBeVisible()
  const rulesTable = page.getByRole("table")
  await expect(rulesTable.getByText("Compartment (redacted)")).toBeVisible()
  await expect(page.getByText("finance-core")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "New access rule" })).toHaveCount(0)
  await expect(page.getByText("Read-only")).toBeVisible()
})
