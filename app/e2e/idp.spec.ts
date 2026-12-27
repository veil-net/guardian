import { asRole, dialog, expect, expectRefusal, isMobile, tableRows, test } from "./fixtures"

test.describe("Manage -> Integrations (PR 5)", () => {
  test("admin can view tabs, add a connector, dry-run compile a mapping, and manage SIEM forwarders", async ({
    page,
  }) => {
    const viewOf = (listName: string) =>
      isMobile(page) ? page.getByRole("list", { name: listName }) : page.locator("table")
    await page.goto("/manage/integrations")
    await expect(page.getByRole("heading", { name: "Integrations" })).toBeVisible()
    await expect(viewOf("IdP connectors").getByText("contoso-entra")).toBeVisible()

    // Dry-run compile preview resolves AnchorIDs without PII.
    await page.getByRole("tab", { name: "Policy mappings" }).click()
    await expect(viewOf("Policy mappings").getByText("finance-readers")).toBeVisible()
    await viewOf("Policy mappings").getByRole("button", { name: "Preview" }).first().click()
    await expect(page.getByRole("heading", { name: "Dry-run compile preview" })).toBeVisible()
    await expect(page.getByText(/zero UPNs or group names are published to anchor/i)).toBeVisible()
    await page.getByRole("button", { name: "Close" }).first().click()

    // Identity links tab.
    await page.getByRole("tab", { name: "Identity links" }).click()
    await expect(viewOf("Identity links").getByText("alice@contoso.example")).toBeVisible()

    // Realm & workload settings tab.
    await page.getByRole("tab", { name: /Realm/i }).click()
    await expect(page.getByLabel(/Credential lifetime cap/i)).toBeVisible()

    // SIEM forwarders tab.
    await page.getByRole("tab", { name: "SIEM forwarders" }).click()
    await expect(viewOf("SIEM forwarders").getByText("sentinel-primary")).toBeVisible()

    // Add a new connector.
    await page.getByRole("tab", { name: "Connectors" }).click()
    await page.getByRole("button", { name: /Add connector/i }).click()
    await page.getByLabel("Name").fill("okta-scim")
    await page.getByLabel("Provider").selectOption("scim")
    await page.getByLabel("Issuer URL").fill("https://example.okta.com/oauth2/default")
    await page.getByRole("dialog").getByRole("button", { name: /Add connector/i }).click()
    await expect(viewOf("IdP connectors").getByText("okta-scim")).toBeVisible()

    // Mobile card action buttons meet >= 44 px touch targets, and delete requires confirmation.
    if (isMobile(page)) {
      const syncBtn = viewOf("IdP connectors").getByRole("button", { name: "Sync" }).first()
      const delBtn = viewOf("IdP connectors").getByRole("button", { name: "Delete connector okta-scim" })
      const syncBox = await syncBtn.boundingBox()
      const delBox = await delBtn.boundingBox()
      expect(syncBox!.height).toBeGreaterThanOrEqual(44)
      expect(delBox!.width).toBeGreaterThanOrEqual(44)
      expect(delBox!.height).toBeGreaterThanOrEqual(44)
    }
    await viewOf("IdP connectors").getByRole("button", { name: "Delete connector okta-scim" }).click()
    const confirmDelete = dialog(page, "Delete connector")
    await expect(confirmDelete).toBeVisible()
    // Cancel negative control keeps okta-scim.
    await confirmDelete.getByRole("button", { name: "Cancel" }).click()
    await expect(confirmDelete).toHaveCount(0)
    await expect(viewOf("IdP connectors").getByText("okta-scim")).toBeVisible()

    // Failed DELETE shows role="alert" and keeps dialog open; retry succeeds,
    // and dismissal is guarded while delete is in flight without flashing "Delete SIEM forwarder".
    expectRefusal(page, 409)
    let failOnce = true
    let releaseDelete: (() => void) | null = null
    await page.route(/\/api\/guardian\/idp\/connectors\/[^/]+$/, async (route) => {
      if (route.request().method() !== "DELETE") {
        await route.continue()
        return
      }
      if (failOnce) {
        failOnce = false
        await route.fulfill({ status: 409, json: { statusCode: 409, message: "Connector delete conflict" } })
        return
      }
      await new Promise<void>((resolve) => {
        releaseDelete = resolve
      })
      await route.continue()
    })
    await viewOf("IdP connectors").getByRole("button", { name: "Delete connector okta-scim" }).click()
    await expect(confirmDelete).toBeVisible()
    await confirmDelete.getByRole("button", { name: "Delete" }).click()
    await expect(confirmDelete.getByRole("alert")).toContainText("Connector delete conflict")
    await expect(confirmDelete).toBeVisible()
    await confirmDelete.getByRole("button", { name: "Delete" }).click()
    await expect(confirmDelete.getByRole("button", { name: "Deleting…" })).toBeDisabled()
    await expect(confirmDelete.getByRole("button", { name: "Cancel" })).toBeDisabled()
    await page.keyboard.press("Escape")
    await expect(confirmDelete).toBeVisible()
    const watchNoForwarderFlash = async (action: () => Promise<void>) => {
      await page.evaluate(() => {
        const w = window as unknown as { __sawForwarderFlash?: boolean; __flashObs?: MutationObserver }
        w.__sawForwarderFlash = false
        w.__flashObs?.disconnect()
        const obs = new MutationObserver(() => {
          const el = document.querySelector("[data-slot=dialog-content]")
          if (el?.textContent?.includes("Delete SIEM forwarder")) w.__sawForwarderFlash = true
        })
        obs.observe(document.body, { childList: true, subtree: true, characterData: true })
        w.__flashObs = obs
      })
      await action()
      await expect(page.locator("[data-slot=dialog-content]")).toHaveCount(0)
      const saw = await page.evaluate(() => {
        const w = window as unknown as { __sawForwarderFlash?: boolean; __flashObs?: MutationObserver }
        w.__flashObs?.disconnect()
        return Boolean(w.__sawForwarderFlash)
      })
      expect(saw).toBe(false)
    }
    await expect.poll(() => releaseDelete).not.toBeNull()
    await watchNoForwarderFlash(async () => {
      releaseDelete!()
    })
    await expect(viewOf("IdP connectors").getByText("okta-scim")).toHaveCount(0)
    await page.unroute(/\/api\/guardian\/idp\/connectors\/[^/]+$/)

    // Policy mapping delete dialog reflects rule removal + reversibility using ConsequenceList.
    await page.getByRole("tab", { name: "Policy mappings" }).click()
    await viewOf("Policy mappings").getByRole("button", { name: /Delete mapping / }).first().click()
    const mappingDialog = dialog(page, "Delete policy mapping")
    await expect(mappingDialog).toBeVisible()
    await expect(mappingDialog).toContainText("Removes this mapping's compiled rules from its active target policy")
    await expect(mappingDialog).toContainText("Cannot be undone")
    await expect(mappingDialog).not.toContainText("remain until replaced or removed")
    await watchNoForwarderFlash(() => mappingDialog.getByRole("button", { name: "Cancel" }).click())

    // Identity link delete dialog uses "Remove link" action label.
    await page.getByRole("tab", { name: "Identity links" }).click()
    await viewOf("Identity links").getByRole("button", { name: /Remove link for / }).first().click()
    const linkDialog = dialog(page, "Remove identity link")
    await expect(linkDialog).toBeVisible()
    await expect(linkDialog.getByRole("button", { name: "Remove link" })).toBeVisible()
    await watchNoForwarderFlash(() => linkDialog.getByRole("button", { name: "Cancel" }).click())
  })

  test("auditor has read-only access without mutation buttons", async ({ page }) => {
    await asRole(page, "auditor")
    await page.goto("/manage/integrations")
    await expect(page.getByRole("heading", { name: "Integrations" })).toBeVisible()
    const connectors = isMobile(page) ? page.getByRole("list", { name: "IdP connectors" }) : page.locator("table")
    await expect(connectors.getByText("contoso-entra")).toBeVisible()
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
    // In fixture mode useOperator() enables /auth/me for managers (use-console.ts),
    // so run against a manager-accessible mutation rather than admin-only Integrations.
    await asRole(page, "manager")
    await page.route("**/api/guardian/realms/*/findings/*/status", async (route) => {
      await route.fulfill({ status: 403, json: { statusCode: 403, message: "Forbidden resource" } })
    })
    const initialMe = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/guardian/auth/me")
    await page.goto("/defence/agent?tab=findings")
    await initialMe
    const title = "Port scan of the office subnet from ws-ops-02"
    const row = isMobile(page)
      ? page.getByRole("list", { name: "Findings" }).getByRole("button", { name: new RegExp(title) })
      : tableRows(page).getByRole("button", { name: title })
    await row.click()
    const meRefetch = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/guardian/auth/me")
    await dialog(page, title).getByRole("button", { name: "Resolve" }).click()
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
