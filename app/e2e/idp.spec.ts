import { asRole, expect, expectRefusal, test } from "./fixtures"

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

  test("403 mutation error triggers /auth/me refetch via ApiError", async ({ page }) => {
    expectRefusal(page, 403)
    await page.goto("/manage/integrations")
    await expect(page.getByText("contoso-entra")).toBeVisible()
    await page.route(/\/api\/guardian\/idp\/connectors\/[^/]+\/sync$/, async (route) => {
      await route.fulfill({ status: 403, json: { statusCode: 403, message: "Forbidden resource" } })
    })
    const meRefetch = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/guardian/auth/me")
    await page.getByRole("button", { name: "Sync" }).first().click()
    await meRefetch
  })

  test("503 query response is not retried", async ({ page }) => {
    expectRefusal(page, 503)
    let hits = 0
    await page.route(/\/api\/guardian\/idp\/connectors$/, async (route) => {
      hits += 1
      await route.fulfill({ status: 503, json: { statusCode: 503, message: "Service unavailable" } })
    })
    await page.goto("/manage/integrations")
    await expect.poll(() => hits).toBe(1)
    // Wait past the default React Query retry backoff (1s) to confirm no retry fires.
    await page.waitForTimeout(1500)
    expect(hits).toBe(1)
  })
})
