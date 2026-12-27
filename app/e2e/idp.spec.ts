import { asRole, dialog, expect, expectRefusal, isMobile, openPage, tableRows, test } from "./fixtures"

test.describe("Manage -> Integrations (PR 5)", () => {
  test("admin can view tabs, add a connector, dry-run compile a mapping, and manage SIEM forwarders", async ({
    page,
  }) => {
    const viewOf = (listName: string) =>
      isMobile(page) ? page.getByRole("list", { name: listName }) : page.locator("table")
    const assertSameTickDeleteGuards = async (targetDialog: ReturnType<typeof dialog>, confirmLabel: string) => {
      const syncCheck = await targetDialog.evaluate((dialogEl, label) => {
        const buttons = Array.from(dialogEl.querySelectorAll<HTMLButtonElement>("button"))
        const confirmBtn = buttons.find((btn) => btn.textContent?.trim() === label)
        const cancelBtn = buttons.find((btn) => btn.textContent?.trim() === "Cancel")
        const closeBtn = dialogEl.querySelector<HTMLButtonElement>('[data-slot="dialog-close"]')
        if (!confirmBtn) throw new Error(`Missing confirm button '${label}'`)
        if (!cancelBtn) throw new Error("Missing cancel button 'Cancel'")
        if (!closeBtn) throw new Error("Missing close button '[data-slot=\"dialog-close\"]'")
        confirmBtn.click()
        confirmBtn.click()
        const cancelWasEnabled =
          !cancelBtn.disabled &&
          cancelBtn.getAttribute("aria-disabled") !== "true" &&
          !cancelBtn.hasAttribute("data-disabled")
        cancelBtn.click()
        closeBtn.click()
        confirmBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
        return { cancelWasEnabled }
      }, confirmLabel)
      expect(syncCheck.cancelWasEnabled).toBe(true)
    }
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

    // syncConnector holds "Syncing…" only on the clicked row while the sibling row stays "Sync" & disabled.
    const itemOf = (listName: string, name: string) =>
      isMobile(page)
        ? page.getByRole("list", { name: listName }).getByRole("listitem").filter({ hasText: name })
        : page.locator("tbody tr").filter({ hasText: name })
    let releaseSync: (() => void) | null = null
    await page.route(/\/api\/guardian\/idp\/connectors\/[^/]+\/sync$/, async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue()
        return
      }
      await new Promise<void>((resolve) => {
        releaseSync = resolve
      })
      await route.continue()
    })
    const contosoRow = itemOf("IdP connectors", "contoso-entra")
    const oktaRow = itemOf("IdP connectors", "okta-scim")
    await contosoRow.getByRole("button", { name: "Sync" }).click()
    await expect(contosoRow.getByRole("button", { name: "Syncing…" })).toBeDisabled()
    await expect(oktaRow.getByRole("button", { name: "Sync" })).toBeDisabled()
    await expect(oktaRow.getByRole("button", { name: "Syncing…" })).toHaveCount(0)
    await expect.poll(() => releaseSync).not.toBeNull()
    releaseSync!()
    await expect(contosoRow.getByRole("button", { name: "Sync" })).toBeEnabled()
    await page.unroute(/\/api\/guardian\/idp\/connectors\/[^/]+\/sync$/)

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

    // Idle positive controls for assertSameTickDeleteGuards: confirm the exact
    // closeBtn.click() and synthetic Escape keydown triggers dismiss an idle dialog.
    await viewOf("IdP connectors").getByRole("button", { name: "Delete connector okta-scim" }).click()
    await expect(confirmDelete).toBeVisible()
    await confirmDelete.evaluate((dialogEl) => {
      const closeBtn = dialogEl.querySelector<HTMLButtonElement>('[data-slot="dialog-close"]')
      if (!closeBtn) throw new Error("Missing close button '[data-slot=\"dialog-close\"]'")
      closeBtn.click()
    })
    await expect(confirmDelete).toHaveCount(0)
    await expect(viewOf("IdP connectors").getByText("okta-scim")).toBeVisible()

    await viewOf("IdP connectors").getByRole("button", { name: "Delete connector okta-scim" }).click()
    await expect(confirmDelete).toBeVisible()
    await confirmDelete.evaluate((dialogEl) => {
      const buttons = Array.from(dialogEl.querySelectorAll<HTMLButtonElement>("button"))
      const confirmBtn = buttons.find((btn) => btn.textContent?.trim() === "Delete")
      if (!confirmBtn) throw new Error("Missing confirm button 'Delete'")
      confirmBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    })
    await expect(confirmDelete).toHaveCount(0)
    await expect(viewOf("IdP connectors").getByText("okta-scim")).toBeVisible()

    // Failed DELETE shows role="alert" and keeps dialog open; retry succeeds,
    // and dismissal is guarded while delete is in flight without flashing "Delete SIEM forwarder".
    expectRefusal(page, 409)
    let failOnce = true
    let connectorRetryDeleteHits = 0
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
      connectorRetryDeleteHits += 1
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
    await assertSameTickDeleteGuards(confirmDelete, "Delete")
    await expect(confirmDelete.getByRole("button", { name: "Deleting…" })).toBeDisabled()
    await expect(confirmDelete.getByRole("button", { name: "Cancel" })).toBeDisabled()
    await expect(confirmDelete.getByRole("button", { name: "Cancel" })).toHaveAttribute("aria-disabled", "true")
    await expect(confirmDelete.getByRole("button", { name: "Cancel" })).toHaveAttribute("data-disabled", "")
    await expect.poll(() => releaseDelete).not.toBeNull()
    expect(connectorRetryDeleteHits).toBe(1)
    await page.keyboard.press("Escape")
    await page.waitForTimeout(150)
    await expect(confirmDelete).toBeVisible()
    await expect(confirmDelete).toHaveAttribute("data-open", "")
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
    await expect(mappingDialog).toContainText("Refused if the target policy is paused (nothing removed, mapping kept).")
    await expect(mappingDialog).toContainText("Otherwise removes this mapping's compiled rules from the active target policy; if no rules remain, deletes the policy unless it is explicitly default-allow and was not created by this mapping (in which case the empty policy stays).")
    await expect(mappingDialog).not.toContainText("409")
    await expect(mappingDialog).toContainText("Cannot be undone")
    await expect(mappingDialog).not.toContainText("remain until replaced or removed")
    await watchNoForwarderFlash(() => mappingDialog.getByRole("button", { name: "Cancel" }).click())

    // Identity link delete dialog uses "Remove link" / "Removing…" and guards double-click.
    await page.getByRole("tab", { name: "Identity links" }).click()
    let linkDeleteHits = 0
    let releaseLinkDelete: (() => void) | null = null
    await page.route(/\/api\/guardian\/idp\/links\/[^/]+$/, async (route) => {
      if (route.request().method() !== "DELETE") {
        await route.continue()
        return
      }
      linkDeleteHits += 1
      await new Promise<void>((resolve) => {
        releaseLinkDelete = resolve
      })
      await route.continue()
    })
    await viewOf("Identity links").getByRole("button", { name: /Remove link for / }).first().click()
    const linkDialog = dialog(page, "Remove identity link")
    await expect(linkDialog).toBeVisible()
    await expect(linkDialog.getByRole("button", { name: "Remove link" })).toBeVisible()
    await assertSameTickDeleteGuards(linkDialog, "Remove link")
    await expect(linkDialog.getByRole("button", { name: "Removing…" })).toBeDisabled()
    await expect(linkDialog.getByRole("button", { name: "Deleting…" })).toHaveCount(0)
    await expect(linkDialog.getByRole("button", { name: "Cancel" })).toBeDisabled()
    await expect(linkDialog.getByRole("button", { name: "Cancel" })).toHaveAttribute("aria-disabled", "true")
    await expect(linkDialog.getByRole("button", { name: "Cancel" })).toHaveAttribute("data-disabled", "")
    await expect.poll(() => releaseLinkDelete).not.toBeNull()
    expect(linkDeleteHits).toBe(1)
    await page.waitForTimeout(150)
    await expect(linkDialog).toBeVisible()
    await expect(linkDialog).toHaveAttribute("data-open", "")
    await watchNoForwarderFlash(async () => {
      releaseLinkDelete!()
    })
    await expect(viewOf("Identity links").getByText("alice@contoso.example")).toHaveCount(0)
    expect(linkDeleteHits).toBe(1)
    await page.unroute(/\/api\/guardian\/idp\/links\/[^/]+$/)

    // SIEM forwarders: export holds "Exporting…" while in flight, and delete opens/cancels cleanly.
    await page.getByRole("tab", { name: "SIEM forwarders" }).click()
    const sentinelRow = itemOf("SIEM forwarders", "sentinel-primary")
    await expect(sentinelRow).toBeVisible()
    let releaseExport: (() => void) | null = null
    await page.route(/\/api\/guardian\/idp\/siem\/[^/]+\/export$/, async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue()
        return
      }
      await new Promise<void>((resolve) => {
        releaseExport = resolve
      })
      await route.continue()
    })
    await sentinelRow.getByRole("button", { name: "Export now" }).click()
    await expect(sentinelRow.getByRole("button", { name: "Exporting…" })).toBeDisabled()
    await expect.poll(() => releaseExport).not.toBeNull()
    releaseExport!()
    await expect(sentinelRow.getByRole("button", { name: "Export now" })).toBeEnabled()
    await page.unroute(/\/api\/guardian\/idp\/siem\/[^/]+\/export$/)

    await sentinelRow.getByRole("button", { name: "Delete forwarder sentinel-primary" }).click()
    const forwarderDialog = dialog(page, "Delete SIEM forwarder")
    await expect(forwarderDialog).toBeVisible()
    await expect(forwarderDialog).toContainText("sentinel-primary")
    await forwarderDialog.getByRole("button", { name: "Cancel" }).click()
    await expect(forwarderDialog).toHaveCount(0)
    await expect(sentinelRow).toBeVisible()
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

  test("deleting a compiled policy mapping invalidates cached /data and /policies queries", async ({ page }) => {
    const viewOf = (listName: string) =>
      isMobile(page) ? page.getByRole("list", { name: listName }) : page.locator("table")

    // Compile the seeded mapping first, then prime both /data and /network/policies caches (staleTime = 60s).
    await page.goto("/manage/integrations")
    await expect(page.getByRole("heading", { name: "Integrations" })).toBeVisible()
    await page.getByRole("tab", { name: "Policy mappings" }).click()
    const compileResp = page.waitForResponse(
      (r) => /\/api\/guardian\/idp\/mappings\/[^/]+\/compile$/.test(new URL(r.url()).pathname) && r.ok(),
    )
    await viewOf("Policy mappings").getByRole("button", { name: "Compile" }).first().click()
    await compileResp

    const primeData = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/guardian/data/cluster")
    await openPage(page, "Data")
    await primeData
    await expect(page.getByRole("heading", { level: 1, name: "Data" })).toBeVisible()

    const primePolicies = page.waitForResponse((r) => /\/api\/guardian\/realms\/[^/]+\/policies$/.test(new URL(r.url()).pathname))
    await openPage(page, "Network", "Policies")
    await primePolicies
    await expect(page.getByRole("heading", { level: 1, name: "Policies" })).toBeVisible()

    // Navigate back via SPA (preserving QueryClient cache) and delete the compiled mapping.
    await openPage(page, "Manage", "Integrations")
    await page.getByRole("tab", { name: "Policy mappings" }).click()
    await viewOf("Policy mappings").getByRole("button", { name: /Delete mapping / }).first().click()
    const confirm = dialog(page, "Delete policy mapping")
    await expect(confirm).toBeVisible()
    const delResp = page.waitForResponse(
      (r) =>
        /\/api\/guardian\/idp\/mappings\/[^/]+$/.test(new URL(r.url()).pathname) &&
        r.request().method() === "DELETE" &&
        r.ok(),
    )
    await confirm.getByRole("button", { name: "Delete" }).click()
    await delResp
    await expect(confirm).toHaveCount(0)

    // Returning to /data and /network/policies within staleTime must refetch invalidated queries.
    const dataRefetch = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/guardian/data/cluster")
    await openPage(page, "Data")
    await dataRefetch

    const policiesRefetch = page.waitForRequest((r) =>
      /\/api\/guardian\/realms\/[^/]+\/policies$/.test(new URL(r.url()).pathname),
    )
    await openPage(page, "Network", "Policies")
    await policiesRefetch
  })
})
