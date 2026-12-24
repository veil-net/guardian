import { asRole, expect, test } from "./fixtures"

test.describe("Manage -> Integrations (PR 5)", () => {
  test("admin can view tabs, add a connector, dry-run compile a mapping, and manage SIEM forwarders", async ({
    page,
  }) => {
    await page.goto("/manage/integrations")
    await expect(page.getByRole("heading", { name: "Integrations" })).toBeVisible()
    await expect(page.getByText("contoso-entra")).toBeVisible()

    // Dry-run compile preview resolves AnchorIDs without PII.
    await page.getByRole("tab", { name: "Policy mappings" }).click()
    await expect(page.getByText("finance-readers")).toBeVisible()
    await page.getByRole("button", { name: "Preview" }).first().click()
    await expect(page.getByRole("heading", { name: "Dry-run compile preview" })).toBeVisible()
    await expect(page.getByText(/zero UPNs or group names are published to anchor/i)).toBeVisible()
    await page.getByRole("button", { name: "Close" }).first().click()

    // Identity links tab.
    await page.getByRole("tab", { name: "Identity links" }).click()
    await expect(page.getByText("alice@contoso.example")).toBeVisible()

    // Realm & workload settings tab.
    await page.getByRole("tab", { name: /Realm/i }).click()
    await expect(page.getByLabel(/Credential lifetime cap/i)).toBeVisible()

    // SIEM forwarders tab.
    await page.getByRole("tab", { name: "SIEM forwarders" }).click()
    await expect(page.getByText("sentinel-primary")).toBeVisible()

    // Add a new connector.
    await page.getByRole("tab", { name: "Connectors" }).click()
    await page.getByRole("button", { name: /Add connector/i }).click()
    await page.getByLabel("Name").fill("okta-scim")
    await page.getByLabel("Provider").selectOption("scim")
    await page.getByLabel("Issuer URL").fill("https://example.okta.com/oauth2/default")
    await page.getByRole("dialog").getByRole("button", { name: /Add connector/i }).click()
    await expect(page.getByText("okta-scim")).toBeVisible()
  })

  test("auditor has read-only access without mutation buttons", async ({ page }) => {
    await asRole(page, "auditor")
    await page.goto("/manage/integrations")
    await expect(page.getByRole("heading", { name: "Integrations" })).toBeVisible()
    await expect(page.getByText("contoso-entra")).toBeVisible()
    await expect(page.getByRole("button", { name: /Add connector/i })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Sync" })).toHaveCount(0)
  })

  test("manager cannot access Integrations", async ({ page }) => {
    await asRole(page, "manager")
    await page.goto("/manage/integrations")
    await expect(page.getByText(/restricted to human administrators and auditors/i)).toBeVisible()
  })
})
