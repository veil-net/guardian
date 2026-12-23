import { asRole, dialog, expect, isMobile, test, toast } from "./fixtures"

test("admin manages network rules in evaluation order, resolves shadowing, deletes with confirm, runs simulator, wizard, and promote-to-block @desktop", async ({
  page,
}) => {
  await page.goto("/protect/policies")
  await expect(page.getByRole("heading", { level: 1, name: "Policies" })).toBeVisible()

  // Seeded office rules are displayed in canonical evaluation order (priority DESC):
  // #1 Block legacy telnet (200), #2 Allow ops HTTPS (100), #3 Allow finance DB (90), #4 Legacy HTTPS allow (50, shadowed by #2)
  const rulesTable = page.getByRole("table")
  const rows = rulesTable.locator("tbody tr")
  await expect(rows.nth(0)).toContainText("#1")
  await expect(rows.nth(0)).toContainText("Block legacy telnet")
  await expect(rows.nth(1)).toContainText("#2")
  await expect(rows.nth(1)).toContainText("Allow ops HTTPS")
  await expect(rulesTable.getByText("Allow finance DB")).toBeVisible()
  await expect(rulesTable.getByText("Compartment: finance-core")).toBeVisible()
  await expect(rulesTable.getByText(/Shadowed by #2/)).toBeVisible()

  // Test access simulator runs against backend endpoint
  await page.getByRole("button", { name: "Test access" }).click()
  const sim = dialog(page, "Test access")
  await expect(sim).toBeVisible()
  await sim.getByRole("button", { name: "Run test" }).click()
  await expect(sim.getByText("Verdict")).toBeVisible()
  await sim.getByRole("button", { name: "Close" }).first().click()

  // Resolve shadowed rule with one click (preserving Block legacy telnet priority 200)
  await rulesTable.getByRole("button", { name: /Move above #2/ }).click()
  await expect(toast(page, "Rules published across realm")).toBeVisible()
  await expect(rulesTable.locator("tbody tr").nth(0)).toContainText("priority 200")

  // Add a new rule
  await page.getByRole("button", { name: "New access rule" }).click()
  const editor = dialog(page, "New access rule")
  await editor.getByLabel("Name").fill("Allow monitoring")
  await editor.getByLabel("Port (blank = any)").fill("9100")
  await editor.getByRole("button", { name: "Save rule" }).click()
  await expect(rulesTable.getByText("Allow monitoring")).toBeVisible()

  // Removing a rule requires confirmation
  await rulesTable.getByRole("button", { name: "Remove Allow monitoring" }).click()
  const confirmDel = dialog(page, "Remove access rule")
  await expect(confirmDel).toContainText("Allow monitoring")
  await confirmDel.getByRole("button", { name: "Remove rule" }).click()
  await expect(rulesTable.getByText("Allow monitoring")).toHaveCount(0)

  // Active defense tab shows promote-to-block ("Block node") and 3-step wizard with review
  await page.getByRole("tab", { name: /Active defense & traps/ }).click()
  await expect(page.getByText("Slowdown on ws-ops-03")).toBeVisible()
  await expect(page.getByRole("button", { name: "Block node" })).toBeVisible()

  await page.getByRole("button", { name: "Add defense or trap" }).click()
  const wiz = dialog(page, "Add defense or trap")
  await expect(wiz.getByLabel("Protection type")).toContainText("Redirect to honeypot")
  await wiz.getByRole("button", { name: "Next" }).click()
  await wiz.getByRole("button", { name: "Next" }).click()
  await expect(wiz.getByText("Step 3 of 3")).toBeVisible()
  await expect(wiz.getByLabel("What will be published")).toBeVisible()
  await wiz.getByRole("button", { name: "Publish", exact: true }).click()
  await expect(toast(page, /tarpit on .* published/)).toBeVisible()

  // Promote-to-block dialog promotes a defense policy to a peer block
  await page.getByRole("button", { name: "Block node" }).first().click()
  const promote = dialog(page, "Block node")
  await promote.getByLabel("Reason").fill("Confirmed exfiltration attempt")
  await promote.getByRole("button", { name: "Block node" }).click()
  await expect(toast(page, "Node blocked and temporary protection retired")).toBeVisible()

  // Controls tab saves wire TLS version (0x0304 = 772, 0x0303 = 771) and resets cleanly on realm switch
  await page.getByRole("tab", { name: /Routing, limits, encryption & DNS/ }).click()
  const tlsSelect = page.getByLabel("Minimum TLS version")
  await expect(tlsSelect).toHaveValue("772")
  await tlsSelect.selectOption("771")
  await page.getByRole("button", { name: "Save encryption rules" }).click()
  await expect(toast(page, "Encryption rules saved")).toBeVisible()

  await page.goto("/protect/policies?realm=field")
  await page.getByRole("tab", { name: /Routing, limits, encryption & DNS/ }).click()
  await expect(page.getByLabel("Minimum TLS version")).toHaveValue("772")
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

test("auditor reads Policies with redacted compartments in rules and residency, zero write buttons @desktop", async ({ page }) => {
  await asRole(page, "auditor")
  await page.goto("/protect/policies")
  await expect(page.getByRole("heading", { level: 1, name: "Policies" })).toBeVisible()
  const rulesTable = page.getByRole("table")
  await expect(rulesTable.getByText("Compartment (redacted)")).toBeVisible()
  await expect(page.getByText("finance-core")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "New access rule" })).toHaveCount(0)
  await expect(page.getByText("Read-only")).toBeVisible()

  await page.getByRole("tab", { name: /Routing, limits, encryption & DNS/ }).click()
  await expect(page.getByText("Compartment selectors redacted")).toBeVisible()
  await expect(page.getByText("au-sovereign")).toHaveCount(0)
})

test("mobile shows decoy traps card list and auditor can navigate to Temporary access @mobile", async ({ page }) => {
  test.skip(!isMobile(page), "mobile layout and auditor product-pages card")
  await page.goto("/protect/policies")
  await page.getByRole("tab", { name: /Active defense & traps/ }).click()
  const trapsList = page.getByRole("list", { name: "Decoy traps" })
  await expect(trapsList).toBeVisible()

  await asRole(page, "auditor")
  await page.goto("/protect/policies")
  const nav = page.getByRole("navigation", { name: "Protect pages" })
  await expect(nav).toBeVisible()
  await nav.getByRole("link", { name: "Temporary access" }).click()
  await expect(page).toHaveURL(/\/protect\/jit/)
  await expect(page.getByRole("heading", { level: 1, name: "Temporary access" })).toBeVisible()
})
