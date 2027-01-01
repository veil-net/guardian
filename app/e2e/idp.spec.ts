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
    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    )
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
    await expect(mappingDialog).toContainText(/Refused if the target policy is paused \(nothing removed, mapping kept\)\. Otherwise removes this mapping's compiled rules \(idp-[0-9a-f]{8}-\*\) from the active target policy; if no rules remain, deletes the policy unless it is explicitly default-allow and was not created by this mapping \(in which case the empty policy stays\)\./)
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
    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    )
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

  test("auditor has read-only access without mutation buttons or dry-run compile calls", async ({ page }) => {
    const dryRunCalls: string[] = []
    page.on("request", (req) => {
      const u = new URL(req.url())
      if (req.method() === "POST" && u.pathname.endsWith("/compile") && u.searchParams.get("dryRun") === "true") {
        dryRunCalls.push(req.url())
      }
    })
    await asRole(page, "auditor")
    await page.goto("/manage/integrations")
    await expect(page.getByRole("heading", { name: "Integrations" })).toBeVisible()
    const connectors = isMobile(page) ? page.getByRole("list", { name: "IdP connectors" }) : page.locator("table")
    await expect(connectors.getByText("contoso-entra")).toBeVisible()
    await expect(page.getByRole("button", { name: /Add connector/i })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Sync" })).toHaveCount(0)
    await page.getByRole("tab", { name: "Policy mappings" }).click()
    const mappings = isMobile(page) ? page.getByRole("list", { name: "Policy mappings" }) : page.locator("table")
    await expect(mappings.getByText("finance-readers")).toBeVisible()
    await expect(mappings.getByRole("button", { name: "Compile" })).toHaveCount(0)
    expect(dryRunCalls).toEqual([])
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

  test("admin can edit connectors, policy mappings, identity links (userDisabled), and SIEM forwarders", async ({
    page,
  }) => {
    const viewOf = (listName: string) =>
      isMobile(page) ? page.getByRole("list", { name: listName }) : page.locator("table")
    const itemOf = (listName: string, name: string) =>
      isMobile(page)
        ? page.getByRole("list", { name: listName }).getByRole("listitem").filter({ hasText: name })
        : page.locator("tbody tr").filter({ hasText: name })

    await page.goto("/manage/integrations")
    await expect(page.getByRole("heading", { name: "Integrations" })).toBeVisible()

    // 1. Edit connector without wiping saved secrets.
    let connPutBody: Record<string, unknown> | null = null
    await page.route(/\/api\/guardian\/idp\/connectors\/[^/]+$/, async (route) => {
      if (route.request().method() === "PUT") {
        connPutBody = route.request().postDataJSON() as Record<string, unknown>
      }
      await route.continue()
    })
    await viewOf("IdP connectors").getByRole("button", { name: "Edit connector contoso-entra" }).click()
    const connDlg = dialog(page, "Edit IdP connector")
    await expect(connDlg).toBeVisible()
    await expect(connDlg.getByLabel("Client secret")).toHaveAttribute("placeholder", "Leave blank to keep existing")
    await expect(connDlg.getByLabel(/Webhook HMAC secret/)).toHaveAttribute("placeholder", "Leave blank to keep existing")
    await expect(connDlg.getByLabel(/SCIM bearer token/)).toHaveAttribute("placeholder", "Leave blank to keep existing")
    await connDlg.getByLabel("Name").fill("contoso-entra-prod")
    await connDlg.getByLabel("Sync interval (minutes)").fill("30")
    await connDlg.getByRole("button", { name: "Save changes" }).click()
    await expect(connDlg).toHaveCount(0)
    await expect.poll(() => connPutBody).not.toBeNull()
    expect(connPutBody).toMatchObject({ name: "contoso-entra-prod", syncIntervalMinutes: 30 })
    expect(connPutBody).not.toHaveProperty("clientSecret")
    expect(connPutBody).not.toHaveProperty("webhookSecret")
    expect(connPutBody).not.toHaveProperty("scimToken")

    const updatedConnRow = itemOf("IdP connectors", "contoso-entra-prod")
    await expect(updatedConnRow).toBeVisible()
    await expect(updatedConnRow.getByText("Client")).toBeVisible()
    await expect(updatedConnRow.getByText("HMAC")).toBeVisible()
    await expect(updatedConnRow.getByText("SCIM")).toBeVisible()
    await updatedConnRow.getByRole("button", { name: "Edit connector contoso-entra-prod" }).click()
    await expect(dialog(page, "Edit IdP connector").getByLabel("Sync interval (minutes)")).toHaveValue("30")
    await dialog(page, "Edit IdP connector").getByRole("button", { name: "Cancel" }).click()
    await page.unroute(/\/api\/guardian\/idp\/connectors\/[^/]+$/)

    // 2. Edit policy mapping via shared IdpMappingDialog and inspect shared IdpCompilePreviewDialog.
    await page.getByRole("tab", { name: "Policy mappings" }).click()
    let mapPutBody: Record<string, unknown> | null = null
    await page.route(/\/api\/guardian\/idp\/mappings\/[^/]+$/, async (route) => {
      if (route.request().method() === "PUT") {
        mapPutBody = route.request().postDataJSON() as Record<string, unknown>
      }
      await route.continue()
    })
    const finRow = itemOf("Policy mappings", "finance-readers")
    await finRow.getByRole("button", { name: "Edit mapping finance-readers" }).click()
    const mapDlg = dialog(page, "Edit policy mapping")
    await expect(mapDlg).toBeVisible()
    await expect(mapDlg).toContainText("Bucket: finance-ledger")
    await mapDlg.getByLabel("Priority").fill("250")
    await mapDlg.getByRole("button", { name: "Save changes" }).click()
    await expect(mapDlg).toHaveCount(0)
    await expect.poll(() => mapPutBody).not.toBeNull()
    expect(mapPutBody).toMatchObject({ enabled: true, specTemplate: { priority: 250 } })
    await page.unroute(/\/api\/guardian\/idp\/mappings\/[^/]+$/)

    await finRow.getByRole("button", { name: "Preview" }).click()
    const previewDlg = dialog(page, "Dry-run compile preview")
    await expect(previewDlg).toBeVisible()
    await expect(previewDlg).toContainText("idp-33333333-*")
    await expect(previewDlg).toContainText("prio 250")
    await expect(previewDlg).toContainText("alice@contoso.example")
    await previewDlg.getByRole("button", { name: "Close" }).click()
    await expect(previewDlg).toHaveCount(0)

    // 3. Toggle userDisabled on an identity link.
    await page.getByRole("tab", { name: "Identity links" }).click()
    let linkPostBody: Record<string, unknown> | null = null
    await page.route(/\/api\/guardian\/idp\/links$/, async (route) => {
      if (route.request().method() === "POST") {
        linkPostBody = route.request().postDataJSON() as Record<string, unknown>
      }
      await route.continue()
    })
    const aliceRow = itemOf("Identity links", "alice@contoso.example")
    await expect(aliceRow).toBeVisible()
    await aliceRow.getByRole("button", { name: /^Edit link for / }).click()
    const linkDlg = dialog(page, "Edit identity link")
    await expect(linkDlg).toBeVisible()
    await linkDlg.getByRole("checkbox", { name: "User disabled in IdP" }).click()
    await linkDlg.getByRole("button", { name: "Save link" }).click()
    await expect(linkDlg).toHaveCount(0)
    await expect.poll(() => linkPostBody).not.toBeNull()
    expect(linkPostBody).toMatchObject({ userDisabled: true })
    await expect(aliceRow.getByText("Disabled")).toBeVisible()
    await page.unroute(/\/api\/guardian\/idp\/links$/)

    // 4. Edit SIEM forwarder without wiping saved auth token.
    await page.getByRole("tab", { name: "SIEM forwarders" }).click()
    let siemPutBody: Record<string, unknown> | null = null
    await page.route(/\/api\/guardian\/idp\/siem\/[^/]+$/, async (route) => {
      if (route.request().method() === "PUT") {
        siemPutBody = route.request().postDataJSON() as Record<string, unknown>
      }
      await route.continue()
    })
    const sentinelRow = itemOf("SIEM forwarders", "sentinel-primary")
    await sentinelRow.getByRole("button", { name: "Edit forwarder sentinel-primary" }).click()
    const siemDlg = dialog(page, "Edit SIEM forwarder")
    await expect(siemDlg).toBeVisible()
    await expect(siemDlg.getByLabel("Auth / HEC token")).toHaveAttribute("placeholder", "Leave blank to keep existing")
    await siemDlg.getByLabel("Name").fill("sentinel-east")
    await siemDlg.getByRole("checkbox", { name: "Data operations" }).click()
    await siemDlg.getByRole("button", { name: "Save changes" }).click()
    await expect(siemDlg).toHaveCount(0)
    await expect.poll(() => siemPutBody).not.toBeNull()
    expect(siemPutBody).toMatchObject({ name: "sentinel-east", eventTypes: ["control_event"] })
    expect(siemPutBody).not.toHaveProperty("authToken")
    await expect(itemOf("SIEM forwarders", "sentinel-east")).toBeVisible()
    await page.unroute(/\/api\/guardian\/idp\/siem\/[^/]+$/)
  })

  test("filters Identity links and Policy mappings by connectorId and realmId", async ({ page }) => {
    const viewOf = (listName: string) =>
      isMobile(page) ? page.getByRole("list", { name: listName }) : page.locator("table")

    await page.goto("/manage/integrations")
    await expect(page.getByRole("heading", { name: "Integrations" })).toBeVisible()

    // Identity links filters trigger query parameters.
    await page.getByRole("tab", { name: "Identity links" }).click()
    await expect(viewOf("Identity links").getByText("alice@contoso.example")).toBeVisible()

    const linkConnSelect = page.getByLabel("Filter links by connector")
    const linkRealmSelect = page.getByLabel("Filter links by realm")
    const linkConnReq = page.waitForRequest((r) => {
      const u = new URL(r.url())
      return u.pathname === "/api/guardian/idp/links" && u.searchParams.get("connectorId") === "11111111-1111-4111-8111-111111111111"
    })
    await linkConnSelect.selectOption("11111111-1111-4111-8111-111111111111")
    await linkConnReq

    const linkRealmOptions = await linkRealmSelect.locator("option").evaluateAll((opts) =>
      opts.map((o) => (o as HTMLOptionElement).value).filter(Boolean),
    )
    expect(linkRealmOptions.length).toBeGreaterThan(0)
    const pickedRealm = linkRealmOptions[linkRealmOptions.length - 1]
    const linkBothReq = page.waitForRequest((r) => {
      const u = new URL(r.url())
      return (
        u.pathname === "/api/guardian/idp/links" &&
        u.searchParams.get("connectorId") === "11111111-1111-4111-8111-111111111111" &&
        u.searchParams.get("realmId") === pickedRealm
      )
    })
    await linkRealmSelect.selectOption(pickedRealm)
    await linkBothReq

    // Clearing filters stays reachable even when the filter narrows results to zero.
    await page.getByRole("button", { name: "Clear filters" }).first().click()
    await expect(viewOf("Identity links").getByText("alice@contoso.example")).toBeVisible()

    // Policy mappings filters trigger query parameters.
    await page.getByRole("tab", { name: "Policy mappings" }).click()
    await expect(viewOf("Policy mappings").getByText("finance-readers")).toBeVisible()

    const mapConnSelect = page.getByLabel("Filter mappings by connector")
    const mapRealmSelect = page.getByLabel("Filter mappings by realm")
    const mapConnReq = page.waitForRequest((r) => {
      const u = new URL(r.url())
      return u.pathname === "/api/guardian/idp/mappings" && u.searchParams.get("connectorId") === "11111111-1111-4111-8111-111111111111"
    })
    await mapConnSelect.selectOption("11111111-1111-4111-8111-111111111111")
    await mapConnReq

    const mapBothReq = page.waitForRequest((r) => {
      const u = new URL(r.url())
      return (
        u.pathname === "/api/guardian/idp/mappings" &&
        u.searchParams.get("connectorId") === "11111111-1111-4111-8111-111111111111" &&
        u.searchParams.get("realmId") === pickedRealm
      )
    })
    await mapRealmSelect.selectOption(pickedRealm)
    await mapBothReq

    await page.getByRole("button", { name: "Clear filters" }).first().click()
    await expect(viewOf("Policy mappings").getByText("finance-readers")).toBeVisible()
  })

  test("lazy tab fetches, filtered Refresh keys, duplicate groups, disabled view, preview race, compile pending guard, realm href, custom proto/port aliases, and connector cache invalidation", async ({
    page,
  }) => {
    const viewOf = (listName: string) =>
      isMobile(page) ? page.getByRole("list", { name: listName }) : page.locator("table")
    const dupKeyErrors: string[] = []
    page.on("console", (msg) => {
      if (msg.type() === "error" && msg.text().includes("same key")) dupKeyErrors.push(msg.text())
    })

    // 1. Default tab loads only status + connectors (not links/mappings/settings/siem).
    const initialPaths: string[] = []
    const trackInitial = (req: { url: () => string }) => {
      const p = new URL(req.url()).pathname
      if (p.startsWith("/api/guardian/idp/")) initialPaths.push(p)
    }
    page.on("request", trackInitial)
    await page.goto("/manage/integrations")
    await expect(viewOf("IdP connectors").getByText("contoso-entra")).toBeVisible()
    await page.waitForLoadState("networkidle")
    page.off("request", trackInitial)
    expect(initialPaths).toContain("/api/guardian/idp/status")
    expect(initialPaths).toContain("/api/guardian/idp/connectors")
    expect(initialPaths.some((p) => p.endsWith("/links") || p.endsWith("/mappings") || p.endsWith("/settings") || p.endsWith("/siem"))).toBe(false)

    // 2. Duplicate groups in Identity links render without React duplicate-key console error,
    //    and Refresh while filtered refetches the exact filtered URL.
    await page.route(/\/api\/guardian\/idp\/links(\?.*)?$/, async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue()
        return
      }
      const resp = await route.fetch()
      const rows = (await resp.json()) as Array<Record<string, unknown>>
      await route.fulfill({
        status: resp.status(),
        json: rows.map((r) => ({ ...r, groups: ["eng", "eng", "secops-admins"] })),
      })
    })
    await page.getByRole("tab", { name: "Identity links" }).click()
    await expect(viewOf("Identity links").getByText("alice@contoso.example")).toBeVisible()
    const connId = "11111111-1111-4111-8111-111111111111"
    const linkFilterResp = page.waitForResponse((r) => {
      const u = new URL(r.url())
      return u.pathname === "/api/guardian/idp/links" && u.searchParams.get("connectorId") === connId
    })
    await page.getByLabel("Filter links by connector").selectOption(connId)
    await linkFilterResp
    const linkRefreshResp = page.waitForResponse((r) => {
      const u = new URL(r.url())
      return u.pathname === "/api/guardian/idp/links" && u.searchParams.get("connectorId") === connId
    })
    await page.getByRole("button", { name: "Refresh identity links" }).click()
    await linkRefreshResp
    expect(dupKeyErrors).toEqual([])
    await page.unroute(/\/api\/guardian\/idp\/links(\?.*)?$/)

    // 3. Policy mappings: filtered Refresh, custom proto 47 + portStart/portEnd + omitted proto,
    //    preview race guard (Compile now disabled while dryRun=true pending), ?realm= targetHref,
    //    and Compile button pending guard.
    await page.route(/\/api\/guardian\/idp\/mappings(\?.*)?$/, async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue()
        return
      }
      const resp = await route.fetch()
      const rows = (await resp.json()) as Array<Record<string, unknown>>
      await route.fulfill({
        status: resp.status(),
        json: rows.map((m) =>
          m.targetKind === "network-rules"
            ? { ...m, specTemplate: { action: "allow", proto: 47, portStart: 8000, portEnd: 8010, priority: 120 } }
            : m,
        ),
      })
    })
    await page.getByRole("tab", { name: "Policy mappings" }).click()
    await expect(viewOf("Policy mappings").getByText("secops-admins")).toBeVisible()
    const mapFilterResp = page.waitForResponse((r) => {
      const u = new URL(r.url())
      return u.pathname === "/api/guardian/idp/mappings" && u.searchParams.get("connectorId") === connId
    })
    await page.getByLabel("Filter mappings by connector").selectOption(connId)
    await mapFilterResp
    const mapRefreshResp = page.waitForResponse((r) => {
      const u = new URL(r.url())
      return u.pathname === "/api/guardian/idp/mappings" && u.searchParams.get("connectorId") === connId
    })
    await page.getByRole("button", { name: "Refresh policy mappings" }).click()
    await mapRefreshResp

    // Edit dialog preserves proto 47 and portStart/portEnd values.
    await viewOf("Policy mappings").getByRole("button", { name: "Edit mapping secops-admins" }).click()
    const editDlg = dialog(page, "Edit policy mapping")
    await expect(editDlg.getByLabel("Protocol")).toHaveValue("47")
    await expect(editDlg.getByLabel("Protocol")).toContainText("Protocol 47")
    await expect(editDlg.getByLabel("Port min (blank = any)")).toHaveValue("8000")
    await expect(editDlg.getByLabel("Port max (blank = same as min)")).toHaveValue("8010")
    await editDlg.getByRole("button", { name: "Cancel" }).click()
    await expect(editDlg).toHaveCount(0)

    // Dry-run preview holds pending -> Compile now disabled until resolved; targetHref includes ?realm=.
    let releasePreview: (() => void) | null = null
    await page.route(/\/api\/guardian\/idp\/mappings\/[^/]+\/compile\?dryRun=true$/, async (route) => {
      await new Promise<void>((resolve) => {
        releasePreview = resolve
      })
      await route.continue()
    })
    const secopsMapRow = isMobile(page)
      ? viewOf("Policy mappings").getByRole("listitem").filter({ hasText: "secops-admins" })
      : viewOf("Policy mappings").locator("tbody tr").filter({ hasText: "secops-admins" })
    await secopsMapRow.getByRole("button", { name: "Preview" }).click()
    const previewDlg = dialog(page, "Dry-run compile preview")
    await expect(previewDlg).toBeVisible()
    await expect(previewDlg.getByRole("button", { name: "Compile now" })).toBeDisabled()
    await expect(previewDlg.getByRole("link", { name: "Open policy screen" })).toHaveAttribute(
      "href",
      /\/network\/policies\?realm=/,
    )
    await expect.poll(() => releasePreview).not.toBeNull()
    releasePreview!()
    await expect(previewDlg.getByRole("button", { name: "Compile now" })).toBeEnabled()
    await previewDlg.getByRole("button", { name: "Close" }).first().click()
    await page.unroute(/\/api\/guardian\/idp\/mappings\/[^/]+\/compile\?dryRun=true$/)
    await page.unroute(/\/api\/guardian\/idp\/mappings(\?.*)?$/)

    // Compile button disables + shows Compiling… while compiling.
    let releaseCompile: (() => void) | null = null
    await page.route(/\/api\/guardian\/idp\/mappings\/[^/]+\/compile$/, async (route) => {
      await new Promise<void>((resolve) => {
        releaseCompile = resolve
      })
      await route.continue()
    })
    await secopsMapRow.getByRole("button", { name: "Compile" }).click()
    await expect(secopsMapRow.getByRole("button", { name: "Compiling…" })).toBeDisabled()
    await expect.poll(() => releaseCompile).not.toBeNull()
    releaseCompile!()
    await expect(secopsMapRow.getByRole("button", { name: "Compile" })).toBeEnabled()
    await page.unroute(/\/api\/guardian\/idp\/mappings\/[^/]+\/compile$/)

    // 4. updateConnector invalidates cached /data and /policies queries.
    const primeData = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/guardian/data/cluster")
    await openPage(page, "Data")
    await primeData
    const primePolicies = page.waitForResponse((r) => /\/api\/guardian\/realms\/[^/]+\/policies$/.test(new URL(r.url()).pathname))
    await openPage(page, "Network", "Policies")
    await primePolicies

    await openPage(page, "Manage", "Integrations")
    await expect(viewOf("IdP connectors").getByText("contoso-entra")).toBeVisible()
    await viewOf("IdP connectors").getByRole("button", { name: "Edit connector contoso-entra" }).click()
    const connDlg = dialog(page, "Edit IdP connector")
    await connDlg.getByLabel("Name").fill("contoso-renamed")
    await connDlg.getByRole("button", { name: "Save changes" }).click()
    await expect(connDlg).toHaveCount(0)
    await expect(viewOf("IdP connectors").getByText("contoso-renamed")).toBeVisible()

    // Navigate back to Network Policies -> policies query refetches immediately (invalidated!).
    const refetchedPolicies = page.waitForResponse((r) => /\/api\/guardian\/realms\/[^/]+\/policies$/.test(new URL(r.url()).pathname))
    await openPage(page, "Network", "Policies")
    await refetchedPolicies

    // Navigate back to Data -> /data/cluster and /data/acls refetch immediately (invalidated!).
    const primeAcls = page.waitForResponse((r) => /\/api\/guardian\/realms\/[^/]+\/data\/acls$/.test(new URL(r.url()).pathname))
    await openPage(page, "Data", "Policies & holds")
    await primeAcls
    await openPage(page, "Manage", "Integrations")
    await viewOf("IdP connectors").getByRole("button", { name: "Edit connector contoso-renamed" }).click()
    const connDlg2 = dialog(page, "Edit IdP connector")
    await connDlg2.getByLabel("Name").fill("contoso-entra")
    await connDlg2.getByRole("button", { name: "Save changes" }).click()
    await expect(connDlg2).toHaveCount(0)
    const refetchedCluster = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/guardian/data/cluster")
    await openPage(page, "Data")
    await refetchedCluster
    const refetchedAcls = page.waitForResponse((r) => /\/api\/guardian\/realms\/[^/]+\/data\/acls$/.test(new URL(r.url()).pathname))
    await openPage(page, "Data", "Policies & holds")
    await refetchedAcls

    // deleteConnector invalidates cached /data/cluster as well.
    await openPage(page, "Manage", "Integrations")
    await viewOf("IdP connectors").getByRole("button", { name: "Delete connector contoso-entra" }).click()
    const delConnDlg = dialog(page, "Delete connector")
    await delConnDlg.getByRole("button", { name: "Delete" }).click()
    await expect(delConnDlg).toHaveCount(0)
    const refetchedClusterAfterDel = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/guardian/data/cluster")
    await openPage(page, "Data")
    await refetchedClusterAfterDel

    // 5. /manage/integrations with enabled: false renders calm disabled state.
    await page.route(/\/api\/guardian\/idp\/status$/, async (route) => {
      await route.fulfill({
        status: 200,
        json: { enabled: false, connectorCount: 0, activeLinks: 0, activeMappings: 0 },
      })
    })
    await page.goto("/manage/integrations")
    await expect(page.getByText("Air-gapped offline mode active")).toBeVisible()
    await expect(page.getByText(/GUARDIAN_IDP_CONNECTORS=on/)).toBeVisible()
    await expect(page.getByText(/overlay\.idpConnectors=true/)).toBeVisible()
    await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0)
  })

  test("Round 2: active-tab Retry, lazy-tab pending/500 hide EmptyState, dialog Escape guards while pending, and auditor /idp/links isolation", async ({
    page,
  }) => {
    await asRole(page, "admin")
    expectRefusal(page, 500)

    // 1. Two failing tabs: switching to Policy mappings and clicking Retry refetches mappings (NOT links!).
    let linksCalls = 0
    let mappingsCalls = 0
    await page.route(/\/api\/guardian\/idp\/links(?:\?|$)/, (route) => {
      linksCalls += 1
      return route.fulfill({ status: 500, json: { message: "Links boom" } })
    })
    await page.route(/\/api\/guardian\/idp\/mappings(?:\?|$)/, (route) => {
      mappingsCalls += 1
      return route.fulfill({ status: 500, json: { message: "Mappings boom" } })
    })

    await page.goto("/manage/integrations")
    await page.getByRole("tab", { name: "Identity links" }).click()
    await expect(page.getByText("Links boom")).toBeVisible()
    await expect(page.getByText("No identity links yet")).toHaveCount(0)
    await page.getByRole("tab", { name: "Policy mappings" }).click()
    await expect(page.getByText("Mappings boom")).toBeVisible()
    await expect(page.getByText("No group policy mappings")).toHaveCount(0)
    const beforeLinks = linksCalls
    const beforeMappings = mappingsCalls
    await page.getByRole("button", { name: "Retry" }).click()
    await expect.poll(() => mappingsCalls).toBeGreaterThan(beforeMappings)
    expect(linksCalls).toBe(beforeLinks)

    // 2. Lazy-tab pending hides EmptyState and shows Loading.
    await page.unroute(/\/api\/guardian\/idp\/links(?:\?|$)/)
    await page.unroute(/\/api\/guardian\/idp\/mappings(?:\?|$)/)
    let releaseSiem: (() => void) | null = null
    const siemGate = new Promise<void>((resolve) => {
      releaseSiem = resolve
    })
    await page.route(/\/api\/guardian\/idp\/siem(?:\?|$)/, async (route) => {
      await siemGate
      await route.fulfill({ status: 200, json: [] })
    })
    await page.goto("/manage/integrations")
    await page.getByRole("tab", { name: "SIEM forwarders" }).click()
    await expect(page.getByText("No SIEM forwarders configured")).toHaveCount(0)
    await expect(page.getByText(/Loading/i)).toBeVisible()
    releaseSiem!()
    await expect(page.getByText("No SIEM forwarders configured")).toBeVisible()

    // Realm settings pending hides form and shows Loading.
    let releaseRealm: (() => void) | null = null
    const realmGate = new Promise<void>((resolve) => {
      releaseRealm = resolve
    })
    await page.route(/\/api\/guardian\/idp\/realms\/[^/]+\/settings$/, async (route) => {
      await realmGate
      await route.continue()
    })
    await page.getByRole("tab", { name: /Realm/i }).click()
    await expect(page.getByLabel("Credential lifetime cap (hours)")).toHaveCount(0)
    await expect(page.getByText(/Loading/i)).toBeVisible()
    releaseRealm!()
    await expect(page.getByLabel("Credential lifetime cap (hours)")).toBeVisible()
    await page.unroute(/\/api\/guardian\/idp\/realms\/[^/]+\/settings$/)
    await page.unroute(/\/api\/guardian\/idp\/siem(?:\?|$)/)

    // 3. IdpCompilePreviewDialog blocks Escape while compiling.
    await page.goto("/manage/integrations")
    await page.getByRole("tab", { name: "Policy mappings" }).click()
    await page.getByRole("button", { name: "Preview" }).first().click()
    const prevDlg = dialog(page, "Dry-run compile preview")
    await expect(prevDlg.getByRole("button", { name: "Compile now" })).toBeEnabled()
    let releaseCompileNow: (() => void) | null = null
    const compileNowGate = new Promise<void>((resolve) => {
      releaseCompileNow = resolve
    })
    await page.route(/\/api\/guardian\/idp\/mappings\/[^/]+\/compile$/, async (route) => {
      await compileNowGate
      await route.continue()
    })
    await prevDlg.getByRole("button", { name: "Compile now" }).click()
    await expect(prevDlg.getByRole("button", { name: "Compiling…" })).toBeDisabled()
    await page.keyboard.press("Escape")
    await expect(prevDlg).toBeVisible()
    releaseCompileNow!()
    await expect(prevDlg).toHaveCount(0)
    await page.unroute(/\/api\/guardian\/idp\/mappings\/[^/]+\/compile$/)

    // 4. Identity Link dialog blocks Escape & Cancel while saving.
    await page.getByRole("tab", { name: "Identity links" }).click()
    await page.getByRole("button", { name: "Link node" }).click()
    const linkDlg = dialog(page, "Link node identity")
    let releaseSaveLink: (() => void) | null = null
    const saveLinkGate = new Promise<void>((resolve) => {
      releaseSaveLink = resolve
    })
    await page.route(/\/api\/guardian\/idp\/links$/, async (route) => {
      if (route.request().method() === "POST") {
        await saveLinkGate
      }
      await route.continue()
    })
    await linkDlg.getByRole("button", { name: "Save link" }).click()
    await expect(linkDlg.getByRole("button", { name: "Cancel" })).toBeDisabled()
    await page.keyboard.press("Escape")
    await expect(linkDlg).toBeVisible()
    releaseSaveLink!()
    await expect(linkDlg).toHaveCount(0)
    await page.unroute(/\/api\/guardian\/idp\/links$/)

    // 5. Auditor on /manage/integrations Policy mappings tab makes 0 /idp/links requests.
    let auditorLinksHits = 0
    await page.route(/\/api\/guardian\/idp\/links(?:\?|$)/, (route) => {
      auditorLinksHits += 1
      return route.continue()
    })
    await asRole(page, "auditor")
    await page.goto("/manage/integrations")
    await page.getByRole("tab", { name: "Policy mappings" }).click()
    const mapView = isMobile(page)
      ? page.getByRole("list", { name: "Policy mappings" })
      : page.getByRole("table")
    await expect(mapView.getByText("finance-readers")).toBeVisible()
    expect(auditorLinksHits).toBe(0)
  })

  test("Round 3: filtered pending/error states, save-link spinner & double-submit guard, and realm settings error view", async ({
    page,
  }) => {
    await asRole(page, "admin")
    expectRefusal(page, 500)

    // 1. Filtered pending fetch on Identity links shows Loading (not NoMatch); filtered 500 keeps filter select reachable.
    let failLinks = false
    let releaseLinks: (() => void) | null = null
    let linksGate = Promise.resolve()
    await page.route(/\/api\/guardian\/idp\/links(?:\?|$)/, async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue()
        return
      }
      await linksGate
      if (failLinks) {
        await route.fulfill({ status: 500, json: { message: "Filtered links boom" } })
        return
      }
      await route.continue()
    })

    await page.goto("/manage/integrations")
    await page.getByRole("tab", { name: "Identity links" }).click()
    const connFilter = page.getByLabel("Filter links by connector")
    await expect(connFilter).toBeVisible()

    linksGate = new Promise<void>((resolve) => {
      releaseLinks = resolve
    })
    await connFilter.selectOption({ index: 1 })
    await expect(page.getByRole("status").filter({ hasText: "Loading identity links" })).toBeVisible()
    await expect(page.getByText("No identity links match.")).toHaveCount(0)
    releaseLinks!()
    await expect(page.getByRole("status").filter({ hasText: "Loading identity links" })).toHaveCount(0)

    failLinks = true
    linksGate = Promise.resolve()
    await page.getByLabel("Filter links by realm").selectOption({ index: 1 })
    await expect(page.getByText("Filtered links boom")).toBeVisible()
    await expect(page.getByText("Identity links unavailable")).toBeVisible()
    await expect(page.getByText("No identity links match.")).toHaveCount(0)
    await expect(connFilter).toBeVisible()
    await page.unroute(/\/api\/guardian\/idp\/links(?:\?|$)/)

    // 2. Filtered pending fetch on Policy mappings shows Loading (not NoMatch); filtered 500 keeps filter select reachable.
    let failMaps = false
    let releaseMaps: (() => void) | null = null
    let mapsGate = Promise.resolve()
    await page.route(/\/api\/guardian\/idp\/mappings(?:\?|$)/, async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue()
        return
      }
      await mapsGate
      if (failMaps) {
        await route.fulfill({ status: 500, json: { message: "Filtered mappings boom" } })
        return
      }
      await route.continue()
    })

    await page.getByRole("tab", { name: "Policy mappings" }).click()
    const mapConnFilter = page.getByLabel("Filter mappings by connector")
    await expect(mapConnFilter).toBeVisible()

    mapsGate = new Promise<void>((resolve) => {
      releaseMaps = resolve
    })
    await mapConnFilter.selectOption({ index: 1 })
    await expect(page.getByRole("status").filter({ hasText: "Loading policy mappings" })).toBeVisible()
    await expect(page.getByText("No policy mappings match.")).toHaveCount(0)
    releaseMaps!()
    await expect(page.getByRole("status").filter({ hasText: "Loading policy mappings" })).toHaveCount(0)

    failMaps = true
    mapsGate = Promise.resolve()
    await page.getByLabel("Filter mappings by realm").selectOption({ index: 1 })
    await expect(page.getByText("Filtered mappings boom")).toBeVisible()
    await expect(page.getByText("Policy mappings unavailable")).toBeVisible()
    await expect(page.getByText("No policy mappings match.")).toHaveCount(0)
    await expect(mapConnFilter).toBeVisible()
    await page.unroute(/\/api\/guardian\/idp\/mappings(?:\?|$)/)

    // 3. Save link button shows "Saving…" + spinner and rapid double-submit fires at most 1 POST.
    await page.goto("/manage/integrations")
    await page.getByRole("tab", { name: "Identity links" }).click()
    await page.getByRole("button", { name: "Link node" }).click()
    const linkDlg = dialog(page, "Link node identity")
    let postLinkHits = 0
    let releaseSaveLink: (() => void) | null = null
    const saveLinkGate = new Promise<void>((resolve) => {
      releaseSaveLink = resolve
    })
    await page.route(/\/api\/guardian\/idp\/links$/, async (route) => {
      if (route.request().method() === "POST") {
        postLinkHits += 1
        await saveLinkGate
      }
      await route.continue()
    })
    await linkDlg.evaluate((el) => {
      const form = el.querySelector("form")
      if (!form) throw new Error("Missing link form")
      const btn = Array.from(el.querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => b.textContent?.trim() === "Save link",
      )
      if (!btn) throw new Error("Missing Save link button")
      btn.click()
      btn.click()
      form.requestSubmit()
    })
    const savingBtn = linkDlg.getByRole("button", { name: "Saving…" })
    await expect(savingBtn).toBeDisabled()
    await expect(savingBtn.locator('[data-slot="spinner"], svg.animate-spin').first()).toBeVisible()
    await expect.poll(() => postLinkHits).toBe(1)
    releaseSaveLink!()
    await expect(linkDlg).toHaveCount(0)
    expect(postLinkHits).toBe(1)
    await page.unroute(/\/api\/guardian\/idp\/links$/)

    // 4. Realm settings 500 renders ReadError and hides "Credential lifetime cap (hours)".
    await page.route(/\/api\/guardian\/idp\/realms\/[^/]+\/settings$/, (route) =>
      route.fulfill({ status: 500, json: { message: "Realm settings boom" } }),
    )
    await page.getByRole("tab", { name: /Realm/i }).click()
    await expect(page.getByText("Realm settings boom")).toBeVisible()
    await expect(page.getByText("Realm settings unavailable")).toBeVisible()
    await expect(page.getByLabel("Credential lifetime cap (hours)")).toHaveCount(0)
  })

  test("Round 4: realm settings save/empty/race, connector & forwarder pending spinners and double-submit guards", async ({
    page,
  }) => {
    await asRole(page, "admin")

    // 1. Connector add submit shows spinner + "Adding…" and rapid double-submit fires 1 POST.
    await page.goto("/manage/integrations")
    await page.getByRole("button", { name: "Add connector" }).click()
    const connDlg = dialog(page, "Add IdP connector")
    await connDlg.getByLabel("Name").fill("r4-conn-spinner")
    let postConnHits = 0
    let releaseSaveConn: (() => void) | null = null
    const saveConnGate = new Promise<void>((resolve) => {
      releaseSaveConn = resolve
    })
    await page.route(/\/api\/guardian\/idp\/connectors$/, async (route) => {
      if (route.request().method() === "POST") {
        postConnHits += 1
        await saveConnGate
      }
      await route.continue()
    })
    await connDlg.evaluate((el) => {
      const form = el.querySelector("form")
      if (!form) throw new Error("Missing connector form")
      const btn = Array.from(el.querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => b.textContent?.trim() === "Add connector",
      )
      if (!btn) throw new Error("Missing Add connector button")
      btn.click()
      btn.click()
      form.requestSubmit()
    })
    const addingConnBtn = connDlg.getByRole("button", { name: "Adding…" })
    await expect(addingConnBtn).toBeDisabled()
    await expect(addingConnBtn.locator('[data-slot="spinner"], svg.animate-spin').first()).toBeVisible()
    await expect.poll(() => postConnHits).toBe(1)
    releaseSaveConn!()
    await expect(connDlg).toHaveCount(0)
    expect(postConnHits).toBe(1)
    await page.unroute(/\/api\/guardian\/idp\/connectors$/)

    // 2. Connector edit submit shows spinner + "Saving…".
    await page.getByRole("button", { name: /Edit connector r4-conn-spinner/i }).click()
    const editConnDlg = dialog(page, "Edit IdP connector")
    let releaseEditConn: (() => void) | null = null
    const editConnGate = new Promise<void>((resolve) => {
      releaseEditConn = resolve
    })
    await page.route(/\/api\/guardian\/idp\/connectors\/[^/]+$/, async (route) => {
      if (route.request().method() === "PUT") {
        await editConnGate
      }
      await route.continue()
    })
    await editConnDlg.getByRole("button", { name: "Save changes" }).click()
    const savingConnBtn = editConnDlg.getByRole("button", { name: "Saving…" })
    await expect(savingConnBtn).toBeDisabled()
    await expect(savingConnBtn.locator('[data-slot="spinner"], svg.animate-spin').first()).toBeVisible()
    releaseEditConn!()
    await expect(editConnDlg).toHaveCount(0)
    await page.unroute(/\/api\/guardian\/idp\/connectors\/[^/]+$/)

    // 3. Forwarder add submit shows spinner + "Adding…" and rapid double-submit fires 1 POST;
    //    edit submit shows spinner + "Saving…".
    await page.getByRole("tab", { name: "SIEM forwarders" }).click()
    await page.getByRole("button", { name: "Add forwarder" }).click()
    const fwdDlg = dialog(page, "Add SIEM forwarder")
    await fwdDlg.getByLabel("Name").fill("r4-siem-spinner")
    await fwdDlg.getByLabel("HTTPS endpoint URL").fill("https://siem.example.com/r4")
    let postFwdHits = 0
    let releaseSaveFwd: (() => void) | null = null
    const saveFwdGate = new Promise<void>((resolve) => {
      releaseSaveFwd = resolve
    })
    await page.route(/\/api\/guardian\/idp\/siem$/, async (route) => {
      if (route.request().method() === "POST") {
        postFwdHits += 1
        await saveFwdGate
      }
      await route.continue()
    })
    await fwdDlg.evaluate((el) => {
      const form = el.querySelector("form")
      if (!form) throw new Error("Missing forwarder form")
      const btn = Array.from(el.querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => b.textContent?.trim() === "Add forwarder",
      )
      if (!btn) throw new Error("Missing Add forwarder button")
      btn.click()
      btn.click()
      form.requestSubmit()
    })
    const addingFwdBtn = fwdDlg.getByRole("button", { name: "Adding…" })
    await expect(addingFwdBtn).toBeDisabled()
    await expect(addingFwdBtn.locator('[data-slot="spinner"], svg.animate-spin').first()).toBeVisible()
    await expect.poll(() => postFwdHits).toBe(1)
    releaseSaveFwd!()
    await expect(fwdDlg).toHaveCount(0)
    expect(postFwdHits).toBe(1)
    await page.unroute(/\/api\/guardian\/idp\/siem$/)

    await page.getByRole("button", { name: /Edit forwarder r4-siem-spinner/i }).click()
    const editFwdDlg = dialog(page, "Edit SIEM forwarder")
    let releaseEditFwd: (() => void) | null = null
    const editFwdGate = new Promise<void>((resolve) => {
      releaseEditFwd = resolve
    })
    await page.route(/\/api\/guardian\/idp\/siem\/[^/]+$/, async (route) => {
      if (route.request().method() === "PUT") {
        await editFwdGate
      }
      await route.continue()
    })
    await editFwdDlg.getByRole("button", { name: "Save changes" }).click()
    const savingFwdBtn = editFwdDlg.getByRole("button", { name: "Saving…" })
    await expect(savingFwdBtn).toBeDisabled()
    await expect(savingFwdBtn.locator('[data-slot="spinner"], svg.animate-spin').first()).toBeVisible()
    releaseEditFwd!()
    await expect(editFwdDlg).toHaveCount(0)
    await page.unroute(/\/api\/guardian\/idp\/siem\/[^/]+$/)

    // 4. Realm settings rapid double-submit fires 1 PUT, shows spinner + "Saving…", and disables Select realm mid-flight.
    await page.getByRole("tab", { name: /Realm/i }).click()
    const realmSelect = page.getByLabel("Select realm")
    await expect(realmSelect).toBeVisible()
    const lifetimeInput = page.getByLabel("Credential lifetime cap (hours)")
    await expect(lifetimeInput).toBeVisible()
    await lifetimeInput.fill("48")
    let putRealmHits = 0
    let releaseRealmSave: (() => void) | null = null
    const realmSaveGate = new Promise<void>((resolve) => {
      releaseRealmSave = resolve
    })
    await page.route(/\/api\/guardian\/idp\/realms\/[^/]+\/settings$/, async (route) => {
      if (route.request().method() === "PUT") {
        putRealmHits += 1
        await realmSaveGate
      }
      await route.continue()
    })
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => b.textContent?.trim() === "Save realm settings",
      )
      const form = btn?.closest("form")
      if (!btn || !form) throw new Error("Missing Save realm settings form")
      btn.click()
      btn.click()
      form.requestSubmit()
    })
    const savingRealmBtn = page.getByRole("button", { name: "Saving…" })
    await expect(savingRealmBtn).toBeDisabled()
    await expect(savingRealmBtn.locator('[data-slot="spinner"], svg.animate-spin').first()).toBeVisible()
    await expect(realmSelect).toBeDisabled()
    await expect.poll(() => putRealmHits).toBe(1)
    releaseRealmSave!()
    await expect(page.getByRole("button", { name: "Save realm settings" })).toBeVisible()
    await expect(realmSelect).toBeEnabled()
    expect(putRealmHits).toBe(1)
    await page.unroute(/\/api\/guardian\/idp\/realms\/[^/]+\/settings$/)

    // 4b. Cross-realm switch race: failing PUT for realm A does not leak error onto realm B.
    let releaseRaceSave: (() => void) | null = null
    const raceSaveGate = new Promise<void>((resolve) => {
      releaseRaceSave = resolve
    })
    let racePutCount = 0
    await page.route(/\/api\/guardian\/idp\/realms\/[^/]+\/settings$/, async (route) => {
      if (route.request().method() === "PUT") {
        racePutCount += 1
        await raceSaveGate
        await route.fulfill({ status: 500, json: { message: "Stale realm A error" } })
        return
      }
      await route.continue()
    })
    expectRefusal(page, 500)
    await lifetimeInput.fill("72")
    await page.evaluate(() => {
      const sel = document.querySelector<HTMLSelectElement>('select[aria-label="Select realm"]')
      const btn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => b.textContent?.trim() === "Save realm settings",
      )
      const form = btn?.closest("form")
      if (!sel || sel.options.length < 2 || !form) throw new Error("Need >= 2 realms for race test")
      const nextVal = sel.options[1].value
      form.requestSubmit()
      const nativeSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set
      nativeSetter?.call(sel, nextVal)
      sel.dispatchEvent(new Event("change", { bubbles: true }))
    })
    await expect.poll(() => racePutCount).toBe(1)
    releaseRaceSave!()
    await expect(page.getByRole("button", { name: "Save realm settings" })).toBeVisible()
    await expect(page.getByText("Stale realm A error")).toHaveCount(0)
    await page.unroute(/\/api\/guardian\/idp\/realms\/[^/]+\/settings$/)

    // 5. Zero active realms shows EmptyState ("No active realms") instead of infinite Loading.
    await page.route("**/api/guardian/realms", (route) =>
      route.fulfill({ status: 200, json: [] }),
    )
    await page.goto("/manage/integrations")
    await page.getByRole("tab", { name: /Realm/i }).click()
    await expect(page.getByText("No active realms")).toBeVisible()
    await expect(page.getByRole("status").filter({ hasText: "Loading realm settings" })).toHaveCount(0)
  })

  test("Round 5/6: realm inputs disabled while saving, same-tick dialog Cancel/submit/Escape guards, focus retention, mapping pending labels, and Blocked tooltips", async ({
    page,
  }) => {
    await asRole(page, "admin")

    const viewOf = (listName: string) =>
      isMobile(page) ? page.getByRole("list", { name: listName }) : page.locator("table")

    // 1. realmFormWritable disables lifetimeInput and Select realm (with Blocked tooltip) while saving.
    await page.goto("/manage/integrations")
    await page.getByRole("tab", { name: /Realm/i }).click()
    const lifetimeInput = page.getByLabel("Credential lifetime cap (hours)")
    await expect(lifetimeInput).toBeVisible()
    await lifetimeInput.fill("36")
    let releaseSave: (() => void) | null = null
    const saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve
    })
    await page.route(/\/api\/guardian\/idp\/realms\/[^/]+\/settings$/, async (route) => {
      if (route.request().method() === "PUT") {
        await saveGate
      }
      await route.continue()
    })
    await page.getByRole("button", { name: "Save realm settings" }).click()
    await expect(page.getByRole("button", { name: "Saving…" })).toBeDisabled()
    await expect(lifetimeInput).toBeDisabled()
    const realmSelect = page.getByLabel("Select realm")
    await expect(realmSelect).toBeDisabled()
    const realmSelectWrapper = realmSelect.locator("xpath=ancestor::span[@tabindex='0'][1]")
    await expect(realmSelectWrapper).toHaveCount(1)
    await realmSelectWrapper.hover()
    await expect(page.locator("[data-slot=tooltip-content]")).toContainText("Saving realm settings…")
    releaseSave!()
    await expect(page.getByRole("button", { name: "Save realm settings" })).toBeVisible()
    await expect(lifetimeInput).toBeEnabled()
    await expect(realmSelect).toBeEnabled()
    await expect(realmSelect.locator("xpath=ancestor::span[@tabindex='0']")).toHaveCount(0)
    await expect(page.locator("[data-slot=tooltip-content]")).toHaveCount(0)
    await page.unroute(/\/api\/guardian\/idp\/realms\/[^/]+\/settings$/)

    // 2. Connector dialog idle Escape/Cancel positive controls, then same-tick Cancel/Escape guard.
    await page.getByRole("tab", { name: "Connectors" }).click()
    await page.getByRole("button", { name: "Add connector" }).click()
    const connIdleEsc = dialog(page, "Add IdP connector")
    await page.keyboard.press("Escape")
    await expect(connIdleEsc).toHaveCount(0)
    await page.getByRole("button", { name: "Add connector" }).click()
    const connIdleCancel = dialog(page, "Add IdP connector")
    await connIdleCancel.getByRole("button", { name: "Cancel" }).click()
    await expect(connIdleCancel).toHaveCount(0)
    await page.getByRole("button", { name: "Add connector" }).click()
    const connDlg = dialog(page, "Add IdP connector")
    await connDlg.getByLabel("Name").fill("r5-conn-esc")
    let releaseConnEsc: (() => void) | null = null
    const connEscGate = new Promise<void>((resolve) => {
      releaseConnEsc = resolve
    })
    let connEscHits = 0
    await page.route(/\/api\/guardian\/idp\/connectors$/, async (route) => {
      if (route.request().method() === "POST") {
        connEscHits += 1
        await connEscGate
      }
      await route.continue()
    })
    await connDlg.evaluate((el) => {
      const form = el.querySelector("form")
      const buttons = Array.from(el.querySelectorAll<HTMLButtonElement>("button"))
      const cancelBtn = buttons.find((b) => b.textContent?.trim() === "Cancel")
      const submitBtn = buttons.find((b) => b.type === "submit")
      if (!form || !cancelBtn || !submitBtn) throw new Error("Missing connector form controls")
      submitBtn.focus()
      form.requestSubmit()
      cancelBtn.click()
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    })
    await expect.poll(() => connEscHits).toBe(1)
    await expect(connDlg).toBeVisible()
    const addingConnBtn = connDlg.getByRole("button", { name: "Adding…" })
    await expect(addingConnBtn).toBeDisabled()
    await expect(addingConnBtn).toBeFocused()
    await expect(connDlg.getByRole("button", { name: "Cancel" })).toHaveAttribute("data-disabled", "")
    await expect(connDlg.getByRole("button", { name: "Cancel" })).toHaveAttribute("aria-disabled", "true")
    releaseConnEsc!()
    await expect(connDlg).toHaveCount(0)
    expect(connEscHits).toBe(1)
    await page.unroute(/\/api\/guardian\/idp\/connectors$/)

    // 2b. Forwarder dialog idle Escape/Cancel positive controls, then same-tick Cancel/Escape guard.
    await page.getByRole("tab", { name: "SIEM forwarders" }).click()
    await page.getByRole("button", { name: "Add forwarder" }).click()
    const fwdIdleEsc = dialog(page, "Add SIEM forwarder")
    await page.keyboard.press("Escape")
    await expect(fwdIdleEsc).toHaveCount(0)
    await page.getByRole("button", { name: "Add forwarder" }).click()
    const fwdIdleCancel = dialog(page, "Add SIEM forwarder")
    await fwdIdleCancel.getByRole("button", { name: "Cancel" }).click()
    await expect(fwdIdleCancel).toHaveCount(0)
    await page.getByRole("button", { name: "Add forwarder" }).click()
    const fwdDlg = dialog(page, "Add SIEM forwarder")
    await fwdDlg.getByLabel("Name").fill("r6-fwd-cancel")
    await fwdDlg.getByLabel("HTTPS endpoint URL").fill("https://siem.example.com/ingest")
    let releaseFwdCancel: (() => void) | null = null
    const fwdCancelGate = new Promise<void>((resolve) => {
      releaseFwdCancel = resolve
    })
    let fwdCancelHits = 0
    await page.route(/\/api\/guardian\/idp\/siem$/, async (route) => {
      if (route.request().method() === "POST") {
        fwdCancelHits += 1
        await fwdCancelGate
      }
      await route.continue()
    })
    await fwdDlg.evaluate((el) => {
      const form = el.querySelector("form")
      const buttons = Array.from(el.querySelectorAll<HTMLButtonElement>("button"))
      const cancelBtn = buttons.find((b) => b.textContent?.trim() === "Cancel")
      const submitBtn = buttons.find((b) => b.type === "submit")
      if (!form || !cancelBtn || !submitBtn) throw new Error("Missing forwarder form controls")
      submitBtn.focus()
      form.requestSubmit()
      cancelBtn.click()
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    })
    await expect.poll(() => fwdCancelHits).toBe(1)
    await expect(fwdDlg).toBeVisible()
    const addingFwdBtn = fwdDlg.getByRole("button", { name: "Adding…" })
    await expect(addingFwdBtn).toBeDisabled()
    await expect(addingFwdBtn).toBeFocused()
    await expect(fwdDlg.getByRole("button", { name: "Cancel" })).toHaveAttribute("data-disabled", "")
    await expect(fwdDlg.getByRole("button", { name: "Cancel" })).toHaveAttribute("aria-disabled", "true")
    releaseFwdCancel!()
    await expect(fwdDlg).toHaveCount(0)
    expect(fwdCancelHits).toBe(1)
    await page.unroute(/\/api\/guardian\/idp\/siem$/)

    // 3. IdpMappingDialog idle Escape/Cancel positive controls, then same-tick double-submit + Escape/Cancel guard.
    await page.getByRole("tab", { name: "Policy mappings" }).click()
    await page.getByRole("button", { name: "New mapping" }).click()
    const mapIdleEsc = dialog(page, "New policy mapping")
    await page.keyboard.press("Escape")
    await expect(mapIdleEsc).toHaveCount(0)
    await page.getByRole("button", { name: "New mapping" }).click()
    const mapIdleCancel = dialog(page, "New policy mapping")
    await mapIdleCancel.getByRole("button", { name: "Cancel" }).click()
    await expect(mapIdleCancel).toHaveCount(0)
    await page.getByRole("button", { name: "New mapping" }).click()
    const mapCreateDlg = dialog(page, "New policy mapping")
    await mapCreateDlg.getByLabel("IdP group name").fill("r5-pending-group")
    let releaseMapCreate: (() => void) | null = null
    const mapCreateGate = new Promise<void>((resolve) => {
      releaseMapCreate = resolve
    })
    let mapCreateHits = 0
    await page.route(/\/api\/guardian\/idp\/mappings$/, async (route) => {
      if (route.request().method() === "POST") {
        mapCreateHits += 1
        await mapCreateGate
      }
      await route.continue()
    })
    await mapCreateDlg.evaluate((el) => {
      const form = el.querySelector("form")
      const buttons = Array.from(el.querySelectorAll<HTMLButtonElement>("button"))
      const cancelBtn = buttons.find((b) => b.textContent?.trim() === "Cancel")
      const submitBtn = buttons.find((b) => b.type === "submit")
      if (!form || !cancelBtn || !submitBtn) throw new Error("Missing mapping form controls")
      submitBtn.focus()
      form.requestSubmit()
      form.requestSubmit()
      cancelBtn.click()
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    })
    await expect.poll(() => mapCreateHits).toBe(1)
    await expect(mapCreateDlg).toBeVisible()
    const creatingMapBtn = mapCreateDlg.getByRole("button", { name: "Creating…" })
    await expect(creatingMapBtn).toBeDisabled()
    await expect(creatingMapBtn).toBeFocused()
    await expect(creatingMapBtn.locator('[data-slot="spinner"], svg.animate-spin').first()).toBeVisible()
    await expect(mapCreateDlg.getByRole("button", { name: "Cancel" })).toHaveAttribute("data-disabled", "")
    await expect(mapCreateDlg.getByRole("button", { name: "Cancel" })).toHaveAttribute("aria-disabled", "true")
    releaseMapCreate!()
    await expect(mapCreateDlg).toHaveCount(0)
    expect(mapCreateHits).toBe(1)
    await page.unroute(/\/api\/guardian\/idp\/mappings$/)

    await page.getByRole("button", { name: /Edit mapping r5-pending-group/i }).click()
    const mapEditIdleEsc = dialog(page, "Edit policy mapping")
    await page.keyboard.press("Escape")
    await expect(mapEditIdleEsc).toHaveCount(0)
    await page.getByRole("button", { name: /Edit mapping r5-pending-group/i }).click()
    const mapEditIdleCancel = dialog(page, "Edit policy mapping")
    await mapEditIdleCancel.getByRole("button", { name: "Cancel" }).click()
    await expect(mapEditIdleCancel).toHaveCount(0)
    await page.getByRole("button", { name: /Edit mapping r5-pending-group/i }).click()
    const mapEditDlg = dialog(page, "Edit policy mapping")
    let releaseMapEdit: (() => void) | null = null
    const mapEditGate = new Promise<void>((resolve) => {
      releaseMapEdit = resolve
    })
    let mapEditHits = 0
    await page.route(/\/api\/guardian\/idp\/mappings\/[^/]+$/, async (route) => {
      if (route.request().method() === "PUT") {
        mapEditHits += 1
        await mapEditGate
      }
      await route.continue()
    })
    await mapEditDlg.evaluate((el) => {
      const form = el.querySelector("form")
      const buttons = Array.from(el.querySelectorAll<HTMLButtonElement>("button"))
      const cancelBtn = buttons.find((b) => b.textContent?.trim() === "Cancel")
      const submitBtn = buttons.find((b) => b.type === "submit")
      if (!form || !cancelBtn || !submitBtn) throw new Error("Missing mapping edit controls")
      submitBtn.focus()
      form.requestSubmit()
      form.requestSubmit()
      cancelBtn.click()
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    })
    await expect.poll(() => mapEditHits).toBe(1)
    await expect(mapEditDlg).toBeVisible()
    const savingMapBtn = mapEditDlg.getByRole("button", { name: "Saving…" })
    await expect(savingMapBtn).toBeDisabled()
    await expect(savingMapBtn).toBeFocused()
    await expect(savingMapBtn.locator('[data-slot="spinner"], svg.animate-spin').first()).toBeVisible()
    await expect(mapEditDlg.getByRole("button", { name: "Cancel" })).toHaveAttribute("data-disabled", "")
    await expect(mapEditDlg.getByRole("button", { name: "Cancel" })).toHaveAttribute("aria-disabled", "true")
    releaseMapEdit!()
    await expect(mapEditDlg).toHaveCount(0)
    expect(mapEditHits).toBe(1)
    await page.unroute(/\/api\/guardian\/idp\/mappings\/[^/]+$/)

    // 3b. IdpCompilePreviewDialog idle Escape/Close controls, single Tab stop on Compile now, and same-tick guard.
    await viewOf("Policy mappings").getByRole("button", { name: "Preview" }).first().click()
    const previewIdleEsc = dialog(page, "Dry-run compile preview")
    await page.keyboard.press("Escape")
    await expect(previewIdleEsc).toHaveCount(0)
    await viewOf("Policy mappings").getByRole("button", { name: "Preview" }).first().click()
    const previewIdleClose = dialog(page, "Dry-run compile preview")
    await previewIdleClose.getByRole("button", { name: "Close" }).click()
    await expect(previewIdleClose).toHaveCount(0)
    await viewOf("Policy mappings").getByRole("button", { name: "Preview" }).first().click()
    const previewCompileDlg = dialog(page, "Dry-run compile preview")
    const compileNowBtn = previewCompileDlg.getByRole("button", { name: "Compile now" })
    await expect(compileNowBtn).toBeEnabled()
    const enabledOpenPolicyLink = previewCompileDlg.getByRole("link", { name: "Open policy screen" })
    await enabledOpenPolicyLink.focus()
    await page.keyboard.press("Tab")
    const enabledTabTarget = await page.evaluate(() => ({
      tag: document.activeElement?.tagName,
      text: document.activeElement?.textContent?.trim(),
    }))
    expect(enabledTabTarget.tag).toBe("BUTTON")
    expect(enabledTabTarget.text).toBe("Compile now")
    await expect(page.locator("[data-slot=tooltip-content][data-open]")).toHaveCount(0)
    await page.keyboard.press("Tab")
    const enabledAfterTabTarget = await page.evaluate(() => ({
      tag: document.activeElement?.tagName,
      text: document.activeElement?.textContent?.trim(),
    }))
    expect(enabledAfterTabTarget.text).not.toBe("Compile now")
    let releaseCompileNow: (() => void) | null = null
    const compileNowGate = new Promise<void>((resolve) => {
      releaseCompileNow = resolve
    })
    let compileNowHits = 0
    await page.route(/\/api\/guardian\/idp\/mappings\/[^/]+\/compile$/, async (route) => {
      if (route.request().method() === "POST") {
        compileNowHits += 1
        await compileNowGate
      }
      await route.continue()
    })
    await previewCompileDlg.evaluate((el) => {
      const buttons = Array.from(el.querySelectorAll<HTMLButtonElement>("button"))
      const compileBtn = buttons.find((b) => b.textContent?.trim() === "Compile now")
      const closeBtn = buttons.find((b) => b.textContent?.trim() === "Close")
      if (!compileBtn || !closeBtn) throw new Error("Missing preview dialog buttons")
      compileBtn.focus()
      compileBtn.click()
      compileBtn.click()
      closeBtn.click()
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    })
    await expect.poll(() => compileNowHits).toBe(1)
    await expect(previewCompileDlg).toBeVisible()
    const compilingNowBtn = previewCompileDlg.getByRole("button", { name: "Compiling…" })
    await expect(compilingNowBtn).toBeDisabled()
    await expect(compilingNowBtn).toBeFocused()
    await compilingNowBtn.hover()
    await expect(page.locator("[data-slot=tooltip-content][data-open]")).toContainText("Compile already in progress")
    await expect(previewCompileDlg.getByRole("button", { name: "Close" })).toHaveAttribute("data-disabled", "")
    await expect(previewCompileDlg.getByRole("button", { name: "Close" })).toHaveAttribute("aria-disabled", "true")
    releaseCompileNow!()
    await expect(previewCompileDlg).toHaveCount(0)
    expect(compileNowHits).toBe(1)
    await page.unroute(/\/api\/guardian\/idp\/mappings\/[^/]+\/compile$/)

    // 4. Disabled Compile / Compile now buttons use ReasonTooltip directly with focusableWhenDisabled (single Tab stop) on both /manage/integrations and /data/policies.
    await page.route(/\/api\/guardian\/idp\/mappings(?:\?|$)/, async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue()
        return
      }
      const res = await route.fetch()
      const list = (await res.json()) as Array<Record<string, unknown>>
      await route.fulfill({
        status: 200,
        json: list.map((m, i) => (i === 0 ? { ...m, enabled: false } : m)),
      })
    })
    await page.goto("/manage/integrations")
    await page.getByRole("tab", { name: "Policy mappings" }).click()
    const disabledCompile = viewOf("Policy mappings").getByRole("button", { name: "Compile", exact: true }).first()
    await expect(disabledCompile).toBeDisabled()
    await expect(disabledCompile).toHaveAttribute("aria-disabled", "true")
    await expect(disabledCompile.locator("xpath=ancestor::span[@tabindex='0']")).toHaveCount(0)
    await disabledCompile.hover()
    await expect(page.locator("[data-slot=tooltip-content][data-open]")).toContainText("Mapping is disabled")

    await viewOf("Policy mappings").getByRole("button", { name: "Preview" }).first().click()
    const disabledPreviewDlg = dialog(page, "Dry-run compile preview")
    const disabledCompileNow = disabledPreviewDlg.getByRole("button", { name: "Compile now" })
    await expect(disabledCompileNow).toBeDisabled()
    await expect(disabledCompileNow).toHaveAttribute("aria-disabled", "true")
    await expect(disabledCompileNow.locator("xpath=ancestor::span[@tabindex='0']")).toHaveCount(0)
    const disabledOpenPolicyLink = disabledPreviewDlg.getByRole("link", { name: "Open policy screen" })
    await disabledOpenPolicyLink.focus()
    await page.keyboard.press("Tab")
    const disabledTabTarget = await page.evaluate(() => ({
      tag: document.activeElement?.tagName,
      text: document.activeElement?.textContent?.trim(),
    }))
    expect(disabledTabTarget.tag).toBe("BUTTON")
    expect(disabledTabTarget.text).toBe("Compile now")
    await expect(page.locator("[data-slot=tooltip-content][data-open]")).toContainText("Mapping is disabled")
    await page.keyboard.press("Tab")
    const afterTabTarget = await page.evaluate(() => ({
      tag: document.activeElement?.tagName,
      text: document.activeElement?.textContent?.trim(),
    }))
    expect(afterTabTarget.text).not.toBe("Compile now")
    await disabledCompileNow.hover()
    await expect(page.locator("[data-slot=tooltip-content][data-open]")).toContainText("Mapping is disabled")
    await disabledPreviewDlg.getByRole("button", { name: "Close" }).click()
    await expect(disabledPreviewDlg).toHaveCount(0)

    await page.goto("/data/policies?realm=g")
    const policiesPanel = page.getByTestId("idp-policy-mappings-panel")
    await expect(policiesPanel).toBeVisible()
    const policiesView = isMobile(page)
      ? policiesPanel.getByRole("list", { name: "IdP policy mappings" })
      : policiesPanel.locator("table")
    const disabledPanelCompile = policiesView.getByRole("button", { name: "Compile", exact: true }).first()
    await expect(disabledPanelCompile).toBeDisabled()
    await expect(disabledPanelCompile).toHaveAttribute("aria-disabled", "true")
    await expect(disabledPanelCompile.locator("xpath=ancestor::span[@tabindex='0']")).toHaveCount(0)
    await disabledPanelCompile.hover()
    await expect(page.locator("[data-slot=tooltip-content][data-open]")).toContainText("Mapping is disabled")
    await page.unroute(/\/api\/guardian\/idp\/mappings(?:\?|$)/)

    // 4b. With 0 connectors, disabled Link node and New mapping show Blocked tooltips.
    await page.route(/\/api\/guardian\/idp\/connectors(?:\?|$)/, (route) =>
      route.request().method() === "GET"
        ? route.fulfill({ status: 200, json: [] })
        : route.continue(),
    )
    await page.goto("/manage/integrations")
    await page.getByRole("tab", { name: "Identity links" }).click()
    const disabledLinkNode = page.getByRole("button", { name: "Link node" })
    await expect(disabledLinkNode).toBeDisabled()
    const linkNodeWrapper = disabledLinkNode.locator("xpath=ancestor::span[@tabindex='0'][1]")
    await expect(linkNodeWrapper).toHaveCount(1)
    await linkNodeWrapper.hover()
    await expect(page.locator("[data-slot=tooltip-content][data-open]")).toContainText("Add an IdP connector first.")
    await page.mouse.move(0, 0)
    await expect(page.locator("[data-slot=tooltip-content][data-open]")).toHaveCount(0)
    await page.getByRole("tab", { name: "Identity links" }).focus()
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Tab")
      if (await linkNodeWrapper.evaluate((el) => document.activeElement === el)) break
    }
    await expect(linkNodeWrapper).toBeFocused()
    expect(await linkNodeWrapper.evaluate((el) => el.matches(":focus-visible"))).toBe(true)
    await expect(page.locator("[data-slot=tooltip-content][data-open]")).toContainText("Add an IdP connector first.")

    await page.getByRole("tab", { name: "Policy mappings" }).click()
    const disabledNewMapping = page.getByRole("button", { name: "New mapping" })
    await expect(disabledNewMapping).toBeDisabled()
    const newMappingWrapper = disabledNewMapping.locator("xpath=ancestor::span[@tabindex='0'][1]")
    await expect(newMappingWrapper).toHaveCount(1)
    await newMappingWrapper.hover()
    await expect(page.locator("[data-slot=tooltip-content][data-open]")).toContainText("Add an IdP connector first.")
    await page.unroute(/\/api\/guardian\/idp\/connectors(?:\?|$)/)

    // 5. Zero active realms hides Select realm alongside "No active realms".
    await page.route("**/api/guardian/realms", (route) =>
      route.fulfill({ status: 200, json: [] }),
    )
    await page.goto("/manage/integrations")
    await page.getByRole("tab", { name: /Realm/i }).click()
    await expect(page.getByText("No active realms")).toBeVisible()
    await expect(page.getByLabel("Select realm")).toHaveCount(0)
  })

  test("Round 7: row-level double-click guards, connector loading/error Blocked tooltips, and mobile Blocked width", async ({
    page,
  }) => {
    await asRole(page, "admin")
    const viewOf = (listName: string) =>
      isMobile(page) ? page.getByRole("list", { name: listName }) : page.locator("table")

    // 1. Seed one connector, one mapping, and one forwarder for row-level double-click tests.
    await page.goto("/manage/integrations")
    await page.getByRole("button", { name: "Add connector" }).click()
    const cDlg = dialog(page, "Add IdP connector")
    await cDlg.getByLabel("Name").fill("r7-sync-conn")
    await cDlg.getByRole("button", { name: "Add connector" }).click()
    await expect(cDlg).toHaveCount(0)

    await page.getByRole("tab", { name: "Policy mappings" }).click()
    await page.getByRole("button", { name: "New mapping" }).click()
    const mDlg = dialog(page, "New policy mapping")
    await mDlg.getByLabel("IdP group name").fill("r7-compile-group")
    await mDlg.getByRole("button", { name: "Create mapping" }).click()
    await expect(mDlg).toHaveCount(0)

    await page.getByRole("tab", { name: "SIEM forwarders" }).click()
    await page.getByRole("button", { name: "Add forwarder" }).click()
    const fDlg = dialog(page, "Add SIEM forwarder")
    await fDlg.getByLabel("Name").fill("r7-export-fwd")
    await fDlg.getByLabel("HTTPS endpoint URL").fill("https://siem.example.com/r7")
    await fDlg.getByRole("button", { name: "Add forwarder" }).click()
    await expect(fDlg).toHaveCount(0)

    // 2. Synchronous double-click on row Sync, Compile, and Export now each fire exactly 1 request.
    let syncHits = 0
    let releaseSync: (() => void) | null = null
    const syncGate = new Promise<void>((resolve) => {
      releaseSync = resolve
    })
    await page.route(/\/api\/guardian\/idp\/connectors\/[^/]+\/sync$/, async (route) => {
      if (route.request().method() === "POST") {
        syncHits += 1
        await syncGate
      }
      await route.continue()
    })
    await page.getByRole("tab", { name: "Connectors" }).click()
    const connView = viewOf("IdP connectors")
    const syncBtn = connView.getByRole("button", { name: "Sync", exact: true }).first()
    const editConnBtn = connView.getByRole("button", { name: /Edit connector / }).first()
    const syncPad = await syncBtn.evaluate((el) => getComputedStyle(el).paddingInlineStart)
    const editConnPad = await editConnBtn.evaluate((el) => getComputedStyle(el).paddingInlineStart)
    expect(editConnPad).toBe(syncPad)
    await expect(syncBtn).toBeEnabled()
    await syncBtn.evaluate((el) => {
      ;(el as HTMLButtonElement).click()
      ;(el as HTMLButtonElement).click()
    })
    await expect.poll(() => syncHits).toBe(1)
    releaseSync!()
    await expect(syncBtn).toBeEnabled()
    expect(syncHits).toBe(1)
    await page.unroute(/\/api\/guardian\/idp\/connectors\/[^/]+\/sync$/)

    let compileHits = 0
    let releaseCompile: (() => void) | null = null
    const compileGate = new Promise<void>((resolve) => {
      releaseCompile = resolve
    })
    await page.route(/\/api\/guardian\/idp\/mappings\/[^/]+\/compile$/, async (route) => {
      if (route.request().method() === "POST") {
        compileHits += 1
        await compileGate
      }
      await route.continue()
    })
    await page.getByRole("tab", { name: "Policy mappings" }).click()
    const mapView = viewOf("Policy mappings")
    const previewBtn = mapView.getByRole("button", { name: "Preview", exact: true }).first()
    const editMapBtn = mapView.getByRole("button", { name: /Edit mapping / }).first()
    const compileBtn = mapView.getByRole("button", { name: "Compile", exact: true }).first()
    const previewPad = await previewBtn.evaluate((el) => getComputedStyle(el).paddingInlineStart)
    const editMapPad = await editMapBtn.evaluate((el) => getComputedStyle(el).paddingInlineStart)
    const compilePad = await compileBtn.evaluate((el) => getComputedStyle(el).paddingInlineStart)
    expect(previewPad).toBe(compilePad)
    expect(editMapPad).toBe(compilePad)
    await expect(compileBtn).toBeEnabled()
    await compileBtn.evaluate((el) => {
      ;(el as HTMLButtonElement).click()
      ;(el as HTMLButtonElement).click()
    })
    await expect.poll(() => compileHits).toBe(1)
    // While row Compile is in flight, opening Preview disables Compile now with the in-progress reason.
    await previewBtn.click()
    const rowCompilingPreview = dialog(page, "Dry-run compile preview")
    const rowCompilingNowBtn = rowCompilingPreview.getByRole("button", { name: "Compile now" })
    await expect(rowCompilingNowBtn).toBeDisabled()
    await expect(rowCompilingNowBtn).toHaveAttribute("aria-disabled", "true")
    await rowCompilingNowBtn.hover()
    await expect(page.locator("[data-slot=tooltip-content][data-open]")).toContainText("Compile already in progress")
    await rowCompilingPreview.getByRole("button", { name: "Close" }).click()
    await expect(rowCompilingPreview).toHaveCount(0)
    releaseCompile!()
    await expect(compileBtn).toBeEnabled()
    expect(compileHits).toBe(1)

    let exportHits = 0
    let releaseExport: (() => void) | null = null
    const exportGate = new Promise<void>((resolve) => {
      releaseExport = resolve
    })
    await page.route(/\/api\/guardian\/idp\/siem\/[^/]+\/export$/, async (route) => {
      if (route.request().method() === "POST") {
        exportHits += 1
        await exportGate
      }
      await route.continue()
    })
    await page.getByRole("tab", { name: "SIEM forwarders" }).click()
    const fwdView = viewOf("SIEM forwarders")
    const exportBtn = fwdView.getByRole("button", { name: "Export now", exact: true }).first()
    const editFwdBtn = fwdView.getByRole("button", { name: /Edit forwarder / }).first()
    const exportPad = await exportBtn.evaluate((el) => getComputedStyle(el).paddingInlineStart)
    const editFwdPad = await editFwdBtn.evaluate((el) => getComputedStyle(el).paddingInlineStart)
    expect(editFwdPad).toBe(exportPad)
    await expect(exportBtn).toBeEnabled()
    await exportBtn.evaluate((el) => {
      ;(el as HTMLButtonElement).click()
      ;(el as HTMLButtonElement).click()
    })
    await expect.poll(() => exportHits).toBe(1)
    releaseExport!()
    await expect(exportBtn).toBeEnabled()
    expect(exportHits).toBe(1)
    await page.unroute(/\/api\/guardian\/idp\/siem\/[^/]+\/export$/)

    // 2b. Synchronous double-click on IdpPolicyMappingsPanel row Compile fires exactly 1 request.
    compileHits = 0
    let releasePanelCompile: (() => void) | null = null
    const panelCompileGate = new Promise<void>((resolve) => {
      releasePanelCompile = resolve
    })
    await page.unroute(/\/api\/guardian\/idp\/mappings\/[^/]+\/compile$/)
    await page.route(/\/api\/guardian\/idp\/mappings\/[^/]+\/compile$/, async (route) => {
      if (route.request().method() === "POST") {
        compileHits += 1
        await panelCompileGate
      }
      await route.continue()
    })
    await page.goto("/data/policies?realm=g")
    const panel = page.getByTestId("idp-policy-mappings-panel")
    await expect(panel).toBeVisible()
    const panelView = isMobile(page)
      ? panel.getByRole("list", { name: "IdP policy mappings" })
      : panel.locator("table")
    const panelCompileBtn = panelView.getByRole("button", { name: "Compile", exact: true }).first()
    await expect(panelCompileBtn).toBeEnabled()
    await panelCompileBtn.evaluate((el) => {
      ;(el as HTMLButtonElement).click()
      ;(el as HTMLButtonElement).click()
    })
    await expect.poll(() => compileHits).toBe(1)
    releasePanelCompile!()
    await expect(panelCompileBtn).toBeEnabled()
    expect(compileHits).toBe(1)
    await page.unroute(/\/api\/guardian\/idp\/mappings\/[^/]+\/compile$/)

    // 3. Link node and New mapping show loading/error Blocked tooltips (NOT "Add an IdP connector first.").
    let releaseConnectors: (() => void) | null = null
    const connectorsGate = new Promise<void>((resolve) => {
      releaseConnectors = resolve
    })
    await page.route(/\/api\/guardian\/idp\/connectors(?:\?|$)/, async (route) => {
      if (route.request().method() === "GET") {
        await connectorsGate
      }
      await route.continue()
    })
    await page.goto("/manage/integrations")
    await page.getByRole("tab", { name: "Identity links" }).click()
    const loadingLinkNode = page.getByRole("button", { name: "Link node" })
    await expect(loadingLinkNode).toBeDisabled()
    const loadingLinkWrapper = loadingLinkNode.locator("xpath=ancestor::span[@tabindex='0'][1]")
    await loadingLinkWrapper.hover()
    await expect(page.locator("[data-slot=tooltip-content][data-open]")).toContainText("Loading IdP connectors…")

    await page.getByRole("tab", { name: "Policy mappings" }).click()
    const loadingNewMapping = page.getByRole("button", { name: "New mapping" })
    await expect(loadingNewMapping).toBeDisabled()
    const loadingMapWrapper = loadingNewMapping.locator("xpath=ancestor::span[@tabindex='0'][1]")
    await loadingMapWrapper.hover()
    await expect(page.locator("[data-slot=tooltip-content][data-open]")).toContainText("Loading IdP connectors…")
    const connectorsReleased = page.waitForResponse(
      (r) => r.request().method() === "GET" && /\/api\/guardian\/idp\/connectors(?:\?|$)/.test(r.url()),
    )
    releaseConnectors!()
    await connectorsReleased
    await page.unroute(/\/api\/guardian\/idp\/connectors(?:\?|$)/)

    expectRefusal(page, 503)
    await page.route(/\/api\/guardian\/idp\/connectors(?:\?|$)/, (route) =>
      route.request().method() === "GET"
        ? route.fulfill({ status: 503, json: { message: "Connectors blew up" } })
        : route.continue(),
    )
    const connectorsErrResp = page.waitForResponse(
      (r) =>
        r.request().method() === "GET" &&
        /\/api\/guardian\/idp\/connectors(?:\?|$)/.test(r.url()) &&
        r.status() === 503,
    )
    await page.goto("/manage/integrations")
    await connectorsErrResp
    await page.getByRole("tab", { name: "Identity links" }).click()
    const errLinkNode = page.getByRole("button", { name: "Link node" })
    await expect(errLinkNode).toBeDisabled()
    await errLinkNode.locator("xpath=ancestor::span[@tabindex='0'][1]").hover()
    await expect(page.locator("[data-slot=tooltip-content][data-open]")).toContainText("Could not load IdP connectors.")

    await page.getByRole("tab", { name: "Policy mappings" }).click()
    const errNewMapping = page.getByRole("button", { name: "New mapping" })
    await expect(errNewMapping).toBeDisabled()
    await errNewMapping.locator("xpath=ancestor::span[@tabindex='0'][1]").hover()
    await expect(page.locator("[data-slot=tooltip-content][data-open]")).toContainText("Could not load IdP connectors.")
    await page.unroute(/\/api\/guardian\/idp\/connectors(?:\?|$)/)

    // 4. On mobile 390px, Blocked's inner button stretches to match its wrapper width.
    if (isMobile(page)) {
      await page.goto("/network/realms")
      const newSubRealmBtn = page.getByRole("button", { name: "New sub-realm" })
      await expect(newSubRealmBtn).toBeVisible()
      const widths = await newSubRealmBtn.evaluate((btn) => {
        const span = btn.parentElement
        if (!span || span.tagName !== "SPAN") throw new Error("Expected Blocked span wrapper")
        return {
          btn: btn.getBoundingClientRect().width,
          span: span.getBoundingClientRect().width,
        }
      })
      expect(Math.abs(widths.btn - widths.span)).toBeLessThanOrEqual(1)
    }
  })

  test("Round 5: realmError scoped to realmId does not leak when realm A is dropped", async ({
    page,
  }) => {
    await asRole(page, "admin")
    expectRefusal(page, 500)
    await page.clock.install()

    let realmMode: "all" | "dropA" | "empty" = "all"
    let firstRealmId = ""
    await page.route(/\/api\/guardian\/realms$/, async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue()
        return
      }
      if (realmMode === "empty") {
        await route.fulfill({ status: 200, json: [] })
        return
      }
      const res = await route.fetch()
      const list = (await res.json()) as Array<{ id: string; status: string }>
      if (realmMode === "dropA") {
        await route.fulfill({
          status: 200,
          json: list.filter((r) => r.id !== firstRealmId),
        })
        return
      }
      await route.fulfill({ status: 200, json: list })
    })
    await page.route(/\/api\/guardian\/idp\/realms\/[^/]+\/settings$/, (route) =>
      route.request().method() === "PUT"
        ? route.fulfill({ status: 500, json: { message: "Realm A save exploded" } })
        : route.continue(),
    )

    await page.goto("/manage/integrations")
    await page.getByRole("tab", { name: /Realm/i }).click()
    const sel = page.getByLabel("Select realm")
    await expect(sel).toBeVisible()
    firstRealmId = await sel.inputValue()
    expect(firstRealmId).toBeTruthy()
    await expect(page.getByLabel("Credential lifetime cap (hours)")).toBeVisible()
    await page.getByRole("button", { name: "Save realm settings" }).click()
    await expect(page.getByText("Realm A save exploded")).toBeVisible()

    // Drop realm A (keeping realm B) and trigger refetch in place.
    realmMode = "dropA"
    await page.clock.fastForward("02:00")
    await Promise.all([
      page.waitForResponse(
        (r) => r.request().method() === "GET" && /\/api\/guardian\/realms$/.test(r.url()),
      ),
      page.evaluate(() => window.dispatchEvent(new Event("visibilitychange"))),
    ])
    await expect.poll(() => sel.inputValue()).not.toBe(firstRealmId)
    await expect(page.getByText("Realm A save exploded")).toHaveCount(0)

    // Drop all realms -> "No active realms", Select realm hidden, error still absent.
    realmMode = "empty"
    await page.clock.fastForward("02:00")
    await Promise.all([
      page.waitForResponse(
        (r) => r.request().method() === "GET" && /\/api\/guardian\/realms$/.test(r.url()),
      ),
      page.evaluate(() => window.dispatchEvent(new Event("visibilitychange"))),
    ])
    await expect(page.getByText("No active realms")).toBeVisible()
    await expect(page.getByLabel("Select realm")).toHaveCount(0)
    await expect(page.getByText("Realm A save exploded")).toHaveCount(0)
  })

  test("Round 12: IdpPolicyMappingsPanel resets preview on realm switch, uses toolbar+pager, and fires single dryRun POST", async ({
    page,
  }) => {
    const dryRunCalls: string[] = []
    page.on("request", (req) => {
      const u = new URL(req.url())
      if (req.method() === "POST" && u.pathname.endsWith("/compile") && u.searchParams.get("dryRun") === "true") {
        dryRunCalls.push(req.url())
      }
    })
    await page.route(/\/api\/guardian\/idp\/mappings(\?.*)?$/, async (route) => {
      if (route.request().method() !== "GET") return route.continue()
      const u = new URL(route.request().url())
      const realm = u.searchParams.get("realmId") ?? "office"
      return route.fulfill({
        status: 200,
        json: [
          {
            id: realm === "lab" ? "44444444-4444-4444-8444-444444444444" : "33333333-3333-4333-8333-333333333334",
            connectorId: "11111111-1111-4111-8111-111111111111",
            realmId: realm,
            groupName: realm === "lab" ? "lab-admins" : "secops-admins",
            targetKind: "network-rules",
            targetKey: "",
            enabled: true,
            specTemplate: { action: "allow", dstPrefix: "10.20.0.0/24", proto: 6, portMin: 443, portMax: 443, priority: 120 },
            lastCompiledAt: new Date().toISOString(),
            lastCompiledCount: 1,
            updatedAt: new Date().toISOString(),
          },
        ],
      })
    })

    await page.goto("/network/policies?realm=office")
    const panel = page.getByTestId("idp-policy-mappings-panel")
    await expect(panel).toBeVisible()
    // Toolbar search + refresh + pager must exist.
    await expect(panel.getByRole("searchbox", { name: "Search policy mappings" })).toBeVisible()
    await expect(panel.getByRole("button", { name: "Refresh policy mappings" })).toBeVisible()
    await expect(panel.getByText(/Showing 1–1 of 1/)).toBeVisible()

    // Open preview -> exactly 1 dryRun=true POST in production (React Query aborts
    // the in-flight dry-run POST on unmount/close via `signal`, so Strict Mode in
    // dev cancels and re-issues while production sends 1 POST).
    const linksReqPromise = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/guardian/idp/links")
    await panel.getByRole("button", { name: "Preview" }).first().click()
    const previewDlg = dialog(page, "Dry-run compile preview")
    await expect(previewDlg).toBeVisible()
    const linksReq = await linksReqPromise
    expect(new URL(linksReq.url()).searchParams.get("realmId")).toBe("office")
    await expect(previewDlg.getByRole("button", { name: "Compile now" })).toBeEnabled()
    expect(dryRunCalls).toHaveLength(1)
    await previewDlg.getByRole("button", { name: "Close" }).first().click()

    // Reopen preview and switch realm in-place -> preview dialog resets closed on key={realmId}.
    await panel.getByRole("button", { name: "Preview" }).first().click()
    await expect(previewDlg).toBeVisible()
    await page.evaluate(() => {
      window.history.replaceState(null, "", "/network/policies?realm=lab")
    })
    await expect(previewDlg).toHaveCount(0)
    const panelView = isMobile(page)
      ? panel.getByRole("list", { name: "IdP policy mappings" })
      : panel.locator("table")
    await expect(panelView.getByText("lab-admins")).toBeVisible()
  })

  test("Round 12: ManageIntegrationsView resets deleted connector filter to All connectors", async ({
    page,
  }) => {
    await page.clock.install()
    let dropConnector = false
    await page.route(/\/api\/guardian\/idp\/connectors$/, async (route) => {
      if (route.request().method() !== "GET") return route.continue()
      const res = await route.fetch()
      const list = (await res.json()) as Array<{ id: string; name: string }>
      if (dropConnector) {
        return route.fulfill({ status: 200, json: [] })
      }
      return route.fulfill({ status: 200, json: list })
    })

    await page.goto("/manage/integrations")
    await page.getByRole("tab", { name: "Identity links" }).click()
    const linkConnSelect = page.getByLabel("Filter links by connector")
    await expect(linkConnSelect).toBeVisible()
    await linkConnSelect.selectOption("11111111-1111-4111-8111-111111111111")
    await expect(linkConnSelect).toHaveValue("11111111-1111-4111-8111-111111111111")

    // Drop the connector from the server list and trigger refetch in place.
    dropConnector = true
    const unfilteredLinksReq = page.waitForRequest((r) => {
      const u = new URL(r.url())
      return (
        r.method() === "GET" &&
        u.pathname === "/api/guardian/idp/links" &&
        !u.searchParams.has("connectorId")
      )
    })
    await page.clock.fastForward("02:00")
    await Promise.all([
      page.waitForResponse(
        (r) => r.request().method() === "GET" && /\/api\/guardian\/idp\/connectors$/.test(r.url()),
      ),
      unfilteredLinksReq,
      page.evaluate(() => window.dispatchEvent(new Event("visibilitychange"))),
    ])
    await expect(linkConnSelect).toHaveValue("")
  })

  test("Round 13: preview does not re-POST on visibilitychange/online, tooltips are focusable, and auditor sees View link", async ({
    page,
  }) => {
    // 1. Admin preview: must not re-POST on visibilitychange or offline->online, and tooltips work via focus/tap.
    await asRole(page, "admin")
    const fullAnchorId = "anchor0000000000000000000000000000000000000000000001"
    let previewCalls = 0
    await page.route(/\/api\/guardian\/idp\/mappings\/[^/]+\/compile\?dryRun=true$/, async (route) => {
      if (route.request().method() !== "POST") return route.continue()
      previewCalls += 1
      if (previewCalls > 1) {
        return route.fulfill({ status: 500, json: { message: "Should not refetch" } })
      }
      return route.fulfill({
        status: 200,
        json: {
          mappingId: "33333333-3333-4333-8333-333333333333",
          targetKind: "network-rules",
          targetKey: "office",
          ruleCount: 1,
          matchedAnchorIds: [fullAnchorId],
        },
      })
    })

    await page.goto("/manage/integrations")
    await page.getByRole("tab", { name: "Policy mappings" }).click()
    const mapView = isMobile(page)
      ? page.getByRole("list", { name: "Policy mappings" })
      : page.getByRole("table")
    await expect(mapView.getByText("finance-readers")).toBeVisible()
    await mapView.getByRole("button", { name: "Preview" }).first().click()
    const prevDlg = dialog(page, "Dry-run compile preview")
    await expect(prevDlg).toBeVisible()
    await expect.poll(() => previewCalls).toBe(1)

    const tableContainer = prevDlg.locator('[data-slot="table-container"]')
    await expect(tableContainer).toBeVisible()
    const anchorTrigger = prevDlg.locator("tbody span[tabindex='0']").first()
    if (isMobile(page)) {
      // On mobile, the desktop tooltip trigger is hidden so there are no duplicate tab stops.
      await expect(anchorTrigger).toHaveCount(1)
      await expect(anchorTrigger).toBeHidden()
      const scrollOverflow = await tableContainer.evaluate(
        (el) => el.scrollHeight - el.clientHeight,
      )
      expect(scrollOverflow, "table-container overflows vertically").toBeLessThanOrEqual(0)
      const mobileInfoTip = prevDlg.getByRole("button", { name: "Show full AnchorID" }).first()
      const afterBounds = await mobileInfoTip.evaluate((btn) => {
        const row = btn.closest("tr")
        if (!row) throw new Error("Show full AnchorID button has no owning tr")
        const btnRect = btn.getBoundingClientRect()
        const rowRect = row.getBoundingClientRect()
        const after = getComputedStyle(btn, "::after")
        return {
          top: btnRect.top + parseFloat(after.top),
          bottom: btnRect.bottom - parseFloat(after.bottom),
          rowTop: rowRect.top,
          rowBottom: rowRect.bottom,
        }
      })
      expect(afterBounds.top, "::after top clips above owning tr").toBeGreaterThanOrEqual(afterBounds.rowTop)
      expect(afterBounds.bottom, "::after bottom clips below owning tr").toBeLessThanOrEqual(afterBounds.rowBottom)
      await mobileInfoTip.click()
      await expect(page.locator("[data-slot=tooltip-content][data-open]")).toContainText(fullAnchorId)
      await page.keyboard.press("Escape")
      await expect(page.locator("[data-slot=tooltip-content][data-open]")).toHaveCount(0)
      await expect(prevDlg).toBeVisible()
    } else {
      await expect(anchorTrigger).toBeVisible()
      const mobileInfoTip = prevDlg.getByRole("button", { name: "Show full AnchorID", includeHidden: true })
      await expect(mobileInfoTip).toHaveCount(1)
      await expect(mobileInfoTip).toBeHidden()
      // Move focus via keyboard so Base UI's :focus-visible tooltip check triggers.
      await anchorTrigger.focus()
      await page.keyboard.press("Shift+Tab")
      await page.keyboard.press("Tab")
      await expect(anchorTrigger).toBeFocused()
      await expect(page.locator("[data-slot=tooltip-content][data-open]")).toContainText(fullAnchorId)
      await anchorTrigger.blur()
    }

    // Trigger window focus/visibilitychange and offline->online events; preview must stay visible without re-POSTing.
    await page.evaluate(() => {
      window.dispatchEvent(new Event("visibilitychange"))
      window.dispatchEvent(new Event("offline"))
      window.dispatchEvent(new Event("online"))
    })
    await page.waitForTimeout(300)
    expect(previewCalls).toBe(1)
    await expect(prevDlg).not.toContainText("Should not refetch")
    await expect(prevDlg).toContainText("anchor")
    await prevDlg.getByRole("button", { name: "Close" }).first().click()
    await expect(prevDlg).toHaveCount(0)

    if (!isMobile(page)) {
      // PolicyMappingsPanel renders the lastCompiledCount tooltip on /data/policies.
      await page.goto("/data/policies?realm=g")
      const policiesPanel = page.getByTestId("idp-policy-mappings-panel")
      await expect(policiesPanel).toBeVisible()
      const compiledTrigger = policiesPanel.locator("table tbody span[tabindex='0']").first()
      await expect(compiledTrigger).toBeVisible()
      await compiledTrigger.focus()
      await page.keyboard.press("Shift+Tab")
      await page.keyboard.press("Tab")
      await expect(compiledTrigger).toBeFocused()
      await expect(page.locator("[data-slot=tooltip-content][data-open]")).toContainText(
        /\b\d{1,2} [A-Z][a-z]{2} \d{2}:\d{2}\b/,
      )
      await compiledTrigger.blur()
    }

    // 2. Auditor viewing PolicyMappingsPanel with zero connectors sees "View in Manage → Integrations", not "Configure".
    await asRole(page, "auditor")
    await page.route(/\/api\/guardian\/idp\/connectors$/, (route) =>
      route.request().method() === "GET" ? route.fulfill({ status: 200, json: [] }) : route.continue(),
    )
    await page.goto("/data/policies?realm=office")
    await expect(page.getByText("No IdP connectors configured yet.")).toBeVisible()
    await expect(page.getByRole("link", { name: "View in Manage → Integrations" })).toBeVisible()
    await expect(page.getByRole("link", { name: "Configure in Manage → Integrations" })).toHaveCount(0)
  })

  test("Round 14: closing preview aborts in-flight dry-run POST and edit dialog header clears close button at 390px", async ({
    page,
  }) => {
    await asRole(page, "admin")
    const dryRunPattern = /\/api\/guardian\/idp\/mappings\/[^/]+\/compile\?dryRun=true$/
    const previewGate: { release: (() => void) | null } = { release: null }
    await page.route(dryRunPattern, async (route) => {
      if (route.request().method() !== "POST") return route.continue()
      await new Promise<void>((resolve) => {
        previewGate.release = resolve
      })
      try {
        await route.fulfill({
          status: 200,
          json: {
            mappingId: "33333333-3333-4333-8333-333333333333",
            targetKind: "network-rules",
            targetKey: "office",
            ruleCount: 0,
            matchedAnchorIds: [],
          },
        })
      } catch {
        // Expected when the browser aborts the request on dialog close.
      }
    })

    await page.goto("/manage/integrations")
    await page.getByRole("tab", { name: "Policy mappings" }).click()
    const mapView = isMobile(page)
      ? page.getByRole("list", { name: "Policy mappings" })
      : page.getByRole("table")
    await expect(mapView.getByText("finance-readers")).toBeVisible()

    // 1. Closing IdpCompilePreviewDialog aborts the in-flight dry-run POST.
    const failedDryRun = page.waitForEvent(
      "requestfailed",
      (req) => req.method() === "POST" && dryRunPattern.test(req.url()),
    )
    try {
      await mapView.getByRole("button", { name: "Preview" }).first().click()
      const prevDlg = dialog(page, "Dry-run compile preview")
      await expect(prevDlg).toBeVisible()
      await expect.poll(() => previewGate.release).not.toBeNull()
      await prevDlg.getByRole("button", { name: "Close" }).first().click()
      await expect(prevDlg).toHaveCount(0)
      expect((await failedDryRun).failure()?.errorText).toBe("net::ERR_ABORTED")
    } finally {
      void failedDryRun.catch(() => undefined)
      previewGate.release?.()
      await page.unroute(dryRunPattern)
    }

    // 2. Edit policy mapping dialog title & description must not intersect the close button at 390px.
    const origViewport = page.viewportSize()
    await page.setViewportSize({ width: 390, height: 844 })
    try {
      const mobileMapView = page.getByRole("list", { name: "Policy mappings" })
      await expect(mobileMapView.getByText("finance-readers")).toBeVisible()
      await mobileMapView.getByRole("button", { name: "Edit" }).first().click()
      const editDlg = dialog(page, "Edit policy mapping")
      await expect(editDlg).toBeVisible()
      const closeBox = await editDlg.locator('[data-slot="dialog-close"]').boundingBox()
      const titleBox = await editDlg.locator('[data-slot="dialog-title"]').boundingBox()
      const descBox = await editDlg.locator('[data-slot="dialog-description"]').boundingBox()
      expect(closeBox).not.toBeNull()
      expect(titleBox).not.toBeNull()
      expect(descBox).not.toBeNull()
      const overlaps = (
        a: NonNullable<typeof closeBox>,
        b: NonNullable<typeof closeBox>,
      ) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
      expect(overlaps(titleBox!, closeBox!), "DialogTitle overlaps dialog-close").toBe(false)
      expect(overlaps(descBox!, closeBox!), "DialogDescription overlaps dialog-close").toBe(false)
      await editDlg.getByRole("button", { name: "Cancel" }).click()
      await expect(editDlg).toHaveCount(0)
    } finally {
      if (origViewport) await page.setViewportSize(origViewport)
    }
  })
})
