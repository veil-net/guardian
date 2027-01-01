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

test("admin previews and compiles IdP network mapping, resolves node name + UPN, and warns before editing idp-* rules @desktop", async ({
  page,
}) => {
  const consoleErrors: string[] = []
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text())
  })

  // Seeded secops-admins mapping and alice@contoso.example link live on the root realm (g).
  await page.goto("/network/policies?realm=g")
  const panel = page.getByTestId("idp-policy-mappings-panel")
  await expect(panel).toBeVisible()
  const secopsRow = panel.locator("tbody tr").filter({ hasText: "secops-admins" })
  await expect(secopsRow).toBeVisible()

  // Dry-run preview resolves node name, UPN, and posture badge.
  await secopsRow.getByRole("button", { name: "Preview" }).click()
  const preview = dialog(page, "Dry-run compile preview")
  await expect(preview).toBeVisible()
  await expect(preview.getByText("alice@contoso.example")).toBeVisible()
  await expect(preview.getByText("Compliant", { exact: true })).toBeVisible()
  await expect(preview.getByText("idp-33333333-*")).toBeVisible()
  await preview.getByRole("button", { name: "Compile now" }).click()
  await expect(preview).toBeHidden()

  // Compiled provenance banner + rule badge + resolved node name and UPN (rule itself never carries groupName).
  await expect(page.getByText("IdP-managed rules")).toBeVisible()
  await expect(page.getByText("IdP: secops-admins")).toBeVisible()
  const rulesTable = page.getByRole("table").first()
  const idpRuleRow = rulesTable.locator("tbody tr").filter({ hasText: "idp-33333333-1" })
  await expect(idpRuleRow.getByText("IdP rule")).toBeVisible()
  await expect(idpRuleRow.getByText(/genesis-1 \(alice@contoso\.example\)/)).toBeVisible()
  await expect(idpRuleRow).not.toContainText("secops-admins")

  // Pause/resume toggle on idp-* rule warns that manual edits will be overwritten on next compile.
  await idpRuleRow.getByRole("button", { name: /^Active \(idp-33333333-1\): pause$/ }).click()
  await expect(page.getByText(/manual edits to idp-\* rules will be overwritten on next compile/i)).toBeVisible()
  await idpRuleRow.getByRole("button", { name: /^Paused \(idp-33333333-1\): resume$/ }).click()
  await expect(page.getByText(/manual edits to idp-\* rules will be overwritten on next compile/i)).toBeVisible()

  // Edit dialog warns before modifying IdP-compiled rule.
  await idpRuleRow.getByRole("button", { name: /^Edit / }).click()
  const editDlg = dialog(page, "Edit access rule")
  await expect(editDlg.getByText(/Manual changes will be overwritten the next time the IdP mapping compiles/i)).toBeVisible()
  await editDlg.getByRole("button", { name: "Cancel" }).click()
  await expect(editDlg).toBeHidden()

  // Delete dialog also warns before removing IdP-compiled rule.
  await idpRuleRow.getByRole("button", { name: /^Remove / }).click()
  const delDlg = dialog(page, "Remove access rule")
  await expect(delDlg.getByText(/Removing it manually will be overwritten/i)).toBeVisible()
  await delDlg.getByRole("button", { name: "Cancel" }).click()
  await expect(delDlg).toBeHidden()

  expect(consoleErrors.filter((t) => t.includes("same key"))).toEqual([])
})

test("manager sees IdP-managed indicator, node name resolution, and edit warning with zero /idp requests and no group/connector leak @desktop", async ({
  page,
}) => {
  await asRole(page, "manager")
  const idpRequests: string[] = []
  page.on("request", (req) => {
    if (new URL(req.url()).pathname.startsWith("/api/guardian/idp/")) {
      idpRequests.push(req.url())
    }
  })

  // Grab a real node anchorId in office via the API so the rule resolves to a real node name.
  let officeAnchor = ""
  let officeNodeName = ""

  await page.route(/\/api\/guardian\/realms\/office\/policies$/, async (route) => {
    const nodesResp = await page.request.get(route.request().url().replace(/\/policies$/, "/nodes"))
    if (nodesResp.ok()) {
      const nodes = (await nodesResp.json()) as Array<{ name: string; anchorId: string }>
      if (nodes[0]) {
        officeAnchor = nodes[0].anchorId
        officeNodeName = nodes[0].name
      }
    }
    const resp = await route.fetch()
    const policies = (await resp.json()) as Array<Record<string, unknown>>
    const patched = policies.map((p) =>
      p.kind === "rules" && p.targetKey === ""
        ? {
            ...p,
            sourceIdpRuleId: null,
            idpProvenance: [],
            spec: {
              ...(p.spec as Record<string, unknown>),
              rules: [
                {
                  id: "idp-33333333-1",
                  enabled: true,
                  action: "allow",
                  peerKind: "id",
                  peerId: officeAnchor || "anchor1fallback",
                  dstKind: "prefix",
                  dstPrefix: "10.20.0.0/24",
                  proto: 6,
                  portMin: 443,
                  portMax: 443,
                  priority: 250,
                },
                ...(((p.spec as { rules?: unknown[] }).rules) ?? []),
              ],
            },
          }
        : p,
    )
    await route.fulfill({ status: resp.status(), json: patched })
  })

  await page.goto("/network/policies?realm=office")
  await expect(page.getByRole("heading", { level: 1, name: "Network policies" })).toBeVisible()
  await expect(page.getByTestId("idp-policy-mappings-panel")).toHaveCount(0)
  await expect(page.getByText("IdP-managed rules").first()).toBeVisible()
  await expect(page.getByText("secops-admins")).toHaveCount(0)
  await expect(page.getByText("contoso-entra")).toHaveCount(0)
  const idpRuleRow = page.getByRole("table").locator("tbody tr").filter({ hasText: "idp-33333333-1" })
  await expect(idpRuleRow.getByText("IdP rule")).toBeVisible()
  if (officeNodeName) {
    await expect(idpRuleRow.getByText(officeNodeName, { exact: true })).toBeVisible()
  }
  await idpRuleRow.getByRole("button", { name: /^Edit / }).click()
  const editDlg = dialog(page, "Edit access rule")
  await expect(editDlg.getByText(/Manual changes will be overwritten the next time the IdP mapping compiles/i)).toBeVisible()
  expect(idpRequests).toEqual([])
})

test("IdpPolicyMappingsPanel fetches /idp/links lazily only when Preview is clicked @desktop", async ({
  page,
}) => {
  const linkRequests: string[] = []
  page.on("request", (req) => {
    if (new URL(req.url()).pathname === "/api/guardian/idp/links") {
      linkRequests.push(req.url())
    }
  })

  // Test on /data/policies?realm=g so the parent view does not independently call useIdpLinks
  // (Network policies intentionally calls useIdpLinks for rule-row UPN enrichment).
  await page.goto("/data/policies?realm=g")
  const panel = page.getByTestId("idp-policy-mappings-panel")
  await expect(panel).toBeVisible()
  await expect(panel.locator("tbody tr").filter({ hasText: "finance-readers" })).toBeVisible()
  expect(linkRequests).toEqual([])

  await panel.locator("tbody tr").filter({ hasText: "finance-readers" }).getByRole("button", { name: "Preview" }).click()
  await expect(dialog(page, "Dry-run compile preview")).toBeVisible()
  await expect.poll(() => linkRequests.length).toBeGreaterThanOrEqual(1)
  expect(linkRequests.some((u) => new URL(u).searchParams.get("connectorId") === "11111111-1111-4111-8111-111111111111")).toBe(true)
})

test("Network policies IdP panel shows calm disabled notice when overlay.idpConnectors is off @desktop", async ({
  page,
}) => {
  await page.route(/\/api\/guardian\/idp\/status$/, async (route) => {
    await route.fulfill({
      status: 200,
      json: { enabled: false, connectorCount: 0, activeLinks: 0, activeMappings: 0 },
    })
  })
  await page.goto("/network/policies?realm=office")
  const panel = page.getByTestId("idp-policy-mappings-panel")
  await expect(panel).toBeVisible()
  await expect(panel.getByText(/GUARDIAN_IDP_CONNECTORS=on/)).toBeVisible()
  await expect(panel.getByText(/overlay\.idpConnectors=true/)).toBeVisible()
})
