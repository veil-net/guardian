import { asRole, dialog, expect, isMobile, openPage, settle, test, toast } from "./fixtures"

test.describe("service accounts", () => {
  test("lists service accounts, creates one via the 4-step wizard, edits, disables, rotates secret, and revokes it", async ({
    page,
    expectAccessible,
  }) => {
    await page.goto("/manage/service-accounts")
    await expect(page.getByRole("heading", { level: 1, name: "Service accounts" })).toBeVisible()
    await expect(page.getByText("https://guardian.example.gov/mcp")).toBeVisible()
    const listView = isMobile(page) ? page.getByRole("list", { name: "Service accounts" }) : page.getByRole("table")
    await expect(listView.getByText("soc-flow-analyst")).toBeVisible()
    await expect(listView.getByText("sandbox-provisioner")).toBeVisible()
    await expectAccessible()

    // Create via 4-step wizard (slug name + expiresInDays)
    await page.getByRole("button", { name: "Create service account" }).click()
    const d = dialog(page, "Create service account")
    await expect(d).toBeVisible()
    await d.getByLabel("Name").fill("cyber-defense-bot")
    await d.getByLabel("Description").fill("Monitors overlay flows and alerts on anomalies.")
    await d.getByLabel("Expires in (days)").fill("60")
    await d.getByRole("button", { name: "Next" }).click()

    // Step 2: Resource privileges (shadcn Switch matrix — Write implies Read)
    // Only the resource rows table scrolls — never the outer dialog body, on both desktop and mobile.
    const rows = d.locator('[data-slot="permission-catalogue-rows"]')
    await expect(rows).toBeVisible()
    const scrollMetrics = await rows.evaluate((el) => {
      const style = window.getComputedStyle(el)
      const stepBody = el.closest('[data-slot="steps-body"]')
      return {
        overflowY: style.overflowY,
        rowsOverflow: el.scrollHeight > el.clientHeight,
        dialogStepOverflow: stepBody ? stepBody.scrollHeight > stepBody.clientHeight + 2 : false,
      }
    })
    expect(scrollMetrics.overflowY).toBe("auto")
    expect(scrollMetrics.rowsOverflow).toBe(true)
    expect(scrollMetrics.dialogStepOverflow).toBe(false)
    await d.getByRole("switch", { name: "PQC inventory read" }).click()
    await d.getByRole("switch", { name: "Authorities write" }).click()
    await expect(d.getByRole("switch", { name: "Authorities read" })).toBeChecked()
    await d.getByRole("button", { name: "Next" }).click()

    // Step 3: Realm scope (Specific sub-realms via searchable multi-select Combobox)
    await d.getByText("Specific sub-realms").click()
    const realmInput = d.getByLabel("Search sub-realms")
    await realmInput.click()
    await realmInput.fill("lab")
    await page.getByRole("option", { name: /lab/ }).click()
    await d.getByRole("button", { name: "Next" }).click()

    // Step 4: Review & Submit
    await expect(d.getByText("cyber-defense-bot")).toBeVisible()
    await d.getByRole("button", { name: "Create service account" }).click()

    // ShownOnce secret dialog + MCP JSON snippet
    const secretDialog = dialog(page, /Service account cyber-defense-bot created/)
    await expect(secretDialog).toBeVisible()
    await expect(secretDialog.getByText(/Shown once/)).toBeVisible()
    await expect(secretDialog.getByText(/mcpServers/)).toBeVisible()
    await secretDialog.getByRole("button", { name: "Done" }).click()

    await expect(listView.getByText("cyber-defense-bot")).toBeVisible()

    // Open ServiceAccountSheet side panel to edit description, disable, rotate secret, and revoke
    await listView.getByRole("button", { name: /cyber-defense-bot/ }).click()
    const sheet = page.getByRole("dialog", { name: "cyber-defense-bot", exact: true })
    await expect(sheet).toBeVisible()
    const sheetRows = sheet.locator('[data-slot="permission-catalogue-rows"]')
    await expect(sheetRows).toBeVisible()
    const sheetScroll = await sheetRows.evaluate((el) => ({
      overflowY: window.getComputedStyle(el).overflowY,
      rowsOverflow: el.scrollHeight > el.clientHeight,
    }))
    expect(sheetScroll.overflowY).toBe("auto")
    expect(sheetScroll.rowsOverflow).toBe(true)
    await sheet.getByLabel("Description").fill("Updated SOC bot description.")
    await sheet.getByRole("button", { name: "Save changes" }).click()

    // Disable confirmation dialog from side panel header
    await sheet.getByRole("button", { name: "Disable" }).click()
    const disableDialog = dialog(page, /Disable cyber-defense-bot/)
    await expect(disableDialog).toBeVisible()
    await disableDialog.getByRole("button", { name: "Disable" }).click()

    // Rotate secret from side panel footer
    await sheet.getByRole("button", { name: "Rotate secret" }).click()
    const rotateDialog = dialog(page, "Rotate client secret?")
    await expect(rotateDialog).toBeVisible()
    await rotateDialog.getByRole("button", { name: "Rotate secret" }).click()

    const rotatedDialog = dialog(page, /Secret rotated for cyber-defense-bot/)
    await expect(rotatedDialog).toBeVisible()
    await rotatedDialog.getByRole("button", { name: "Done" }).click()

    // Soft-revoke from side panel footer
    await sheet.getByRole("button", { name: "Revoke" }).click()
    const delDialog = dialog(page, /Revoke cyber-defense-bot/)
    await expect(delDialog).toBeVisible()
    await delDialog.getByRole("button", { name: "Revoke service account" }).click()

    // Revoked row stays visible with Revoked status and opens read-only in side panel
    await expect(listView.getByText("cyber-defense-bot")).toBeVisible()
    await listView.getByRole("button", { name: /cyber-defense-bot/ }).click()
    const revokedSheet = page.getByRole("dialog", { name: "cyber-defense-bot", exact: true })
    await expect(revokedSheet).toBeVisible()
    await expect(revokedSheet.getByRole("button", { name: "Save changes" })).toHaveCount(0)
    await expectAccessible()
  })

  test("enforces auditor read-only, lets a manager make them, and blocks a user", async ({ page }) => {
    await asRole(page, "user")
    await page.goto("/manage/service-accounts")
    await expect(page.getByText("Auditor or Manager role required")).toBeVisible()

    await asRole(page, "manager")
    await page.goto("/manage/service-accounts")
    await expect(page.getByRole("button", { name: "Create service account" }).first()).toBeVisible()

    await asRole(page, "auditor")
    await page.goto("/manage/service-accounts")
    const listView = isMobile(page) ? page.getByRole("list", { name: "Service accounts" }) : page.getByRole("table")
    await expect(listView.getByText("soc-flow-analyst")).toBeVisible()
    await expect(page.getByRole("button", { name: "Create service account" })).toHaveCount(0)
  })
})

test.describe("unified resource scoping", () => {
  test("manages sub-realm manager allocations and provisions a scoped guardian-manager via StepsForm", async ({
    page,
    expectAccessible,
  }) => {
    await page.goto("/network/realms/lab")
    await expect(page.getByRole("heading", { level: 1, name: "lab" })).toBeVisible()
    await expect(page.getByText("t.chen")).toBeVisible()
    await expectAccessible()

    // Provision a new scoped guardian-manager (3-step wizard)
    await page.getByRole("button", { name: "Provision account" }).click()
    const d = dialog(page, "Provision scoped account")
    await expect(d).toBeVisible()
    await d.getByLabel("Username").fill("learner-01")
    await d.getByLabel("First name").fill("Ada")
    await d.getByLabel("Last name").fill("Lovelace")
    await d.getByRole("button", { name: "Next" }).click()
    // Step 2: Access (operator pre-selected)
    await d.getByRole("button", { name: "Next" }).click()
    // Step 3: Review & Submit
    await expect(d.getByLabel("Scoped account summary").getByText("learner-01")).toBeVisible()
    await d.getByRole("button", { name: "Provision account" }).click()

    const shown = dialog(page, "Scoped account created")
    await expect(shown).toBeVisible()
    await expect(shown.getByText(/Shown once/)).toBeVisible()
    await expect(shown.getByText(/TOTP/)).toBeVisible()
    await shown.getByRole("button", { name: "Done" }).click()

    const membersList = page.getByRole("list", { name: "Members of lab" })
    await expect(membersList.getByText("learner-01")).toBeVisible()

    // Remove the newly provisioned member
    await page.getByRole("button", { name: "Remove learner-01" }).click()
    const rm = dialog(page, /Remove learner-01/)
    await expect(rm).toBeVisible()
    await rm.getByRole("button", { name: "Remove member" }).click()
    await expect(membersList.getByText("learner-01")).toHaveCount(0)
  })

  test("renders the standard Guardian console for a scoped guardian-manager, strictly limited to allocated sub-realms", async ({
    page,
    expectAccessible,
  }) => {
    await asRole(page, "scoped-manager")
    await page.goto("/overview")
    await expect(page).toHaveURL(/\/overview$/)
    await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible()
    await expect(page.getByText("Security posture across 1 realm.")).toBeVisible()

    // Manage and Audit are theirs too (managers.spec.ts); Stack & compliance and Settings are absent.
    for (const forbidden of ["Stack & compliance", "Settings"]) {
      await expect(page.getByRole("link", { name: forbidden, exact: true })).toHaveCount(0)
    }

    await settle(page)
    await expectAccessible()

    // Realms page shows ONLY allocated sub-realm (`lab`) — never `office`, `field`, or `guardian`.
    await page.goto("/network/realms")
    await expect(page.getByRole("heading", { level: 1, name: "Realms" })).toBeVisible()
    await expect(page.getByRole("link", { name: /^lab\b/ }).first()).toBeVisible()
    await expect(page.getByRole("link", { name: /^office\b/ })).toHaveCount(0)
    await expect(page.getByRole("link", { name: /^field\b/ })).toHaveCount(0)
    await expectAccessible()

    // Visiting another sub-realm directly does not reveal it.
    await page.goto("/network/realms/office")
    await expect(page.getByText("office")).toHaveCount(0)

    // Allocated sub-realm page shows standard Guardian UI and Commission node button (no Members admin panel).
    await page.goto("/network/realms/lab")
    await expect(page.getByRole("heading", { level: 1, name: "lab" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Commission node" })).toBeVisible()
    await expect(page.getByText("Sub-realm members")).toHaveCount(0)

    // Scoped manager can commission a node and assign ownership to any enabled user via GET /accounts/owners.
    await page.getByRole("button", { name: "Commission node" }).click()
    const c = dialog(page, "Commission node")
    await expect(c).toBeVisible()
    await c.getByRole("button", { name: "Next" }).click()
    await c.getByLabel("Name").fill("student-box-01")
    await c.getByRole("button", { name: "Next" }).click()
    await c.getByRole("button", { name: "Next" }).click()
    await c.getByRole("button", { name: "Commission and sign" }).click()

    const m = dialog(page, "student-box-01 commissioned")
    await expect(m).toBeVisible()
    await m.getByRole("button", { name: "Done" }).click()
    await expect(page.getByRole("button", { name: "Open student-box-01" })).toBeVisible()

    // A scoped manager hands a node only to a user they answer for, or keeps it: nobody else is offered.
    await page.getByRole("button", { name: "Open student-box-01" }).click()
    await page.getByRole("button", { name: "Edit owner of student-box-01" }).click()
    const owner = page.getByRole("combobox", { name: "Owner" })
    await expect(owner).toBeVisible()
    // Only the owner it has: no user owns a node in lab yet, and nobody else is theirs to hand it to.
    await expect(owner.getByRole("option")).toHaveCount(1)
    await expect(owner.getByRole("option", { name: /Thi Nguyen/ })).toHaveCount(0)
    await page.getByRole("button", { name: "Cancel" }).click()

    // Discover works for the allocated sub-realm, with the TLS endpoints they made.
    await page.goto("/discover")
    await expect(page.getByRole("heading", { level: 1, name: "Discover" })).toBeVisible()
    await expectAccessible()

    // Stack refuses access.
    await page.goto("/deployment")
    await expect(page.getByText("Admin role required")).toBeVisible()
  })

  test("dual-role scoped manager + auditor gets read-all-realms while keeping writes scoped to memberships", async ({
    page,
  }) => {
    await asRole(page, "scoped-manager")
    let memberships: { realmId: string; realmName: string; access: "operator" | "viewer" }[] = [
      { realmId: "lab", realmName: "lab", access: "operator" },
    ]
    await page.route("**/api/guardian/auth/me", async (route) => {
      const base = await (await route.fetch()).json()
      await route.fulfill({
        json: {
          ...base,
          roles: ["guardian-manager", "guardian-auditor"],
          realmScope: "specific",
          memberships,
        },
      })
    })

    // can.readsEveryone is true -> CredentialCard ("Guardian credential & quota") renders on /overview.
    await page.goto("/overview")
    await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible()
    await expect(page.getByText("Guardian credential & quota")).toBeVisible()

    // can.discoverGlobal is true -> Export menu offers all-realms CycloneDX CBOM.
    await page.goto("/discover/inventory")
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible()
    await page.getByRole("button", { name: "Export" }).click()
    await expect(page.getByRole("menuitem", { name: /CycloneDX CBOM.*all realms/ })).toBeVisible()
    await page.keyboard.press("Escape")

    // can.idpRead is true (and can.idpWrite is false) -> Manage -> Integrations is visible and read-only.
    // Fixture backend authorizes GET /idp/* by cookie role, so forward read requests as auditor for the mocked dual-role /auth/me.
    await page.route(/\/api\/guardian\/idp\//, async (route) => {
      const headers = { ...route.request().headers() }
      const rawCookie = headers.cookie ?? ""
      headers.cookie = /(?:^|;\s*)guardian_fixture_role=/.test(rawCookie)
        ? rawCookie.replace(/guardian_fixture_role=[^;]*/, "guardian_fixture_role=auditor")
        : `${rawCookie}${rawCookie ? "; " : ""}guardian_fixture_role=auditor`
      const resp = await route.fetch({ headers })
      await route.fulfill({ response: resp })
    })
    await page.goto("/manage")
    const integrationsNavLink = page.getByRole("link", { name: "Integrations" }).first()
    await expect(integrationsNavLink).toBeVisible()
    await integrationsNavLink.click()
    await expect(page.getByRole("heading", { level: 1, name: "Integrations" })).toBeVisible()
    const connectorsBox = isMobile(page) ? page.getByRole("list", { name: "IdP connectors" }) : page.locator("table")
    await expect(connectorsBox.getByText("contoso-entra")).toBeVisible()
    await expect(page.getByRole("button", { name: /Add connector/i })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Sync" })).toHaveCount(0)

    // Writes stay scoped to memberships: operator on lab can commission there.
    await page.goto("/network/realms/lab")
    await expect(page.getByRole("heading", { level: 1, name: "lab" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Commission node" })).toBeVisible()

    // Operator on another realm only -> canOperateAnyRealm is true, but canOperateRealm("lab") is false.
    memberships = [{ realmId: "other-realm", realmName: "other-realm", access: "operator" }]
    await page.goto("/network/realms/lab")
    await expect(page.getByRole("heading", { level: 1, name: "lab" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Commission node" })).toHaveCount(0)

    // Viewer-only membership revokes write ability globally while keeping readsEveryone.
    memberships = [{ realmId: "lab", realmName: "lab", access: "viewer" }]
    await page.goto("/overview")
    await expect(page.getByText("Guardian credential & quota")).toBeVisible()
    await expect(page.getByRole("button", { name: "Commission node" })).toHaveCount(0)
  })

  test("dual-role scoped manager + auditor direct navigation to readiness report with delayed /auth/me stays on all realms", async ({
    page,
  }) => {
    await asRole(page, "scoped-manager")
    const reportPaths: string[] = []
    page.on("request", (req) => {
      const p = new URL(req.url()).pathname
      if (p.endsWith("/inventory/report")) reportPaths.push(p)
    })
    await page.route("**/api/guardian/auth/me", async (route) => {
      await new Promise((r) => setTimeout(r, 400))
      const base = await (await route.fetch()).json()
      await route.fulfill({
        json: {
          ...base,
          roles: ["guardian-manager", "guardian-auditor"],
          realmScope: "specific",
          memberships: [{ realmId: "lab", realmName: "lab", access: "operator" }],
        },
      })
    })
    // Fixture backend authorizes GET /inventory/report by cookie role, so forward read as auditor for the mocked dual-role /auth/me.
    await page.route(/\/api\/guardian\/inventory\/report(\?|$)/, async (route) => {
      const headers = { ...route.request().headers() }
      const rawCookie = headers.cookie ?? ""
      headers.cookie = /(?:^|;\s*)guardian_fixture_role=/.test(rawCookie)
        ? rawCookie.replace(/guardian_fixture_role=[^;]*/, "guardian_fixture_role=auditor")
        : `${rawCookie}${rawCookie ? "; " : ""}guardian_fixture_role=auditor`
      const resp = await route.fetch({ headers })
      await route.fulfill({ response: resp })
    })

    await page.goto("/discover/reports/readiness?window=7d&policy=nist")
    await expect(
      page.getByRole("heading", { name: "Post-quantum readiness assessment: all realms" }),
    ).toBeVisible()
    expect(reportPaths).toContain("/api/guardian/inventory/report")
    expect(reportPaths.some((p) => p.includes("/realms/"))).toBe(false)
  })

  test("restricts guardian-auditor to Audit, Discover, Manage, and Policies/JIT read-only without Protect ops or Stack", async ({
    page,
  }) => {
    await asRole(page, "auditor")
    await page.goto("/overview")
    await expect(page).toHaveURL(/\/audit$/)
    await expect(page.getByRole("heading", { level: 1, name: "Audit" })).toBeVisible()
    for (const forbidden of ["Stack & compliance", "Settings"]) {
      await expect(page.getByRole("link", { name: forbidden, exact: true })).toHaveCount(0)
    }
    await page.goto("/network")
    await expect(page.getByText("Manager or User role required")).toBeVisible()
    await page.goto("/network/nodes")
    await expect(page.getByText("Manager or User role required")).toBeVisible()
    await page.goto("/network/policies")
    await expect(page.getByRole("heading", { level: 1, name: "Policies" })).toBeVisible()
    await expect(page.getByRole("button", { name: "New access rule" })).toHaveCount(0)
    await page.goto("/network/jit")
    await expect(page.getByRole("heading", { level: 1, name: "Temporary access" })).toBeVisible()
    await expect(page.getByRole("button", { name: /^(Grant|Request) temporary access$/ })).toHaveCount(0)
  })

  test("restricts guardian-user to owned nodes only and allows enrolment manifest download", async ({ page }) => {
    await asRole(page, "user")
    await page.goto("/network/nodes")
    await expect(page.getByRole("heading", { level: 1, name: "Nodes" })).toBeVisible()
    // Owns gateway-1 (r.okafor); does NOT own gateway-2 (m.hale) or bench-1 (lab/m.hale).
    await expect(page.getByRole("button", { name: "Open gateway-1" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Open gateway-2" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Open bench-1" })).toHaveCount(0)
    // Open owned node sheet: Download manifest is available, Revoke is not.
    await page.getByRole("button", { name: "Open gateway-1" }).click()
    await expect(page.getByRole("button", { name: "Download manifest" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Revoke node" })).toHaveCount(0)
    // Realms are not a user's: their nodes are under Nodes.
    await page.goto("/network/realms/lab")
    await expect(page.getByText("Manager role required")).toBeVisible()
  })

  test("Round 11: synchronous double-clicks on realm member Add, Save, Remove, and Provision send 1 request each", async ({
    page,
  }) => {
    let addPosts = 0
    let releaseAdd: (() => void) | null = null
    const addGate = new Promise<void>((resolve) => {
      releaseAdd = resolve
    })
    let patchCount = 0
    let releasePatch: (() => void) | null = null
    const patchGate = new Promise<void>((resolve) => {
      releasePatch = resolve
    })
    let deleteCount = 0
    let releaseDelete: (() => void) | null = null
    const deleteGate = new Promise<void>((resolve) => {
      releaseDelete = resolve
    })
    let provisionPosts = 0
    let releaseProvision: (() => void) | null = null
    const provisionGate = new Promise<void>((resolve) => {
      releaseProvision = resolve
    })

    await page.route("**/api/guardian/realms/lab/members", async (route) => {
      if (route.request().method() === "POST") {
        addPosts += 1
        await addGate
      }
      return route.continue()
    })
    await page.route("**/api/guardian/realms/lab/members/provision", async (route) => {
      if (route.request().method() === "POST") {
        provisionPosts += 1
        await provisionGate
      }
      return route.continue()
    })
    await page.route("**/api/guardian/realms/lab/members/*", async (route) => {
      if (route.request().url().endsWith("/provision")) return route.fallback()
      if (route.request().method() === "PATCH") {
        patchCount += 1
        await patchGate
      } else if (route.request().method() === "DELETE") {
        deleteCount += 1
        await deleteGate
      }
      return route.continue()
    })

    await page.goto("/network/realms/lab")
    const membersList = page.getByRole("list", { name: "Members of lab" })
    await expect(membersList.getByText("t.chen")).toBeVisible()

    // 1. Add member
    await page.getByRole("button", { name: "Add member" }).click()
    const addDlg = dialog(page, "Add member to lab")
    await expect(addDlg).toBeVisible()
    await addDlg.getByLabel("Account").waitFor({ state: "visible" })
    await addDlg.getByRole("button", { name: "Add member" }).evaluate((el) => {
      const b = el as HTMLButtonElement
      b.focus()
      b.click()
      b.click()
    })
    await expect.poll(() => addPosts).toBe(1)
    releaseAdd!()
    await expect(addDlg).toBeHidden()
    expect(addPosts).toBe(1)

    // 2. MemberAccessEdit Save (t.chen: operator -> viewer)
    const chenRow = membersList.getByRole("listitem").filter({ hasText: "t.chen" })
    await chenRow.getByRole("button", { name: "Edit access for t.chen" }).click()
    const editForm = chenRow.getByRole("form", { name: "Edit access for t.chen" })
    await editForm.getByLabel("Access for t.chen").selectOption("viewer")
    await editForm.getByRole("button", { name: "Save" }).evaluate((el) => {
      const b = el as HTMLButtonElement
      b.focus()
      b.click()
      b.click()
    })
    await expect.poll(() => patchCount).toBe(1)
    releasePatch!()
    await expect(editForm).toBeHidden()
    await expect(chenRow.getByText("Viewer", { exact: true })).toBeVisible()
    expect(patchCount).toBe(1)

    // 3. Remove member
    await page.getByRole("button", { name: "Remove t.chen" }).click()
    const rmDlg = dialog(page, /Remove t\.chen/)
    await expect(rmDlg).toBeVisible()
    await rmDlg.getByRole("button", { name: "Remove member" }).evaluate((el) => {
      const b = el as HTMLButtonElement
      b.focus()
      b.click()
      b.click()
    })
    await expect.poll(() => deleteCount).toBe(1)
    releaseDelete!()
    await expect(rmDlg).toBeHidden()
    expect(deleteCount).toBe(1)

    // 4. Provision account
    await page.getByRole("button", { name: "Provision account" }).click()
    const provDlg = dialog(page, "Provision scoped account")
    await expect(provDlg).toBeVisible()
    await provDlg.getByLabel("Username").fill("r11-user")
    await provDlg.getByLabel("First name").fill("Grace")
    await provDlg.getByLabel("Last name").fill("Hopper")
    await provDlg.getByRole("button", { name: "Next" }).click()
    await provDlg.getByRole("button", { name: "Next" }).click()
    await provDlg.getByRole("button", { name: "Provision account" }).evaluate((el) => {
      const b = el as HTMLButtonElement
      b.focus()
      b.click()
      b.click()
    })
    await expect.poll(() => provisionPosts).toBe(1)
    releaseProvision!()
    const shown = dialog(page, "Scoped account created")
    await expect(shown).toBeVisible()
    expect(provisionPosts).toBe(1)
  })

  test("Round 12: unmount suppresses post-await toast on MemberAccessEdit.save and AddExistingMemberForm.submit", async ({
    page,
  }) => {
    let patchCount = 0
    let releasePatch!: () => void
    const patchGate = new Promise<void>((resolve) => {
      releasePatch = resolve
    })
    let addPosts = 0
    let releaseAdd!: () => void
    const addGate = new Promise<void>((resolve) => {
      releaseAdd = resolve
    })

    await page.route("**/api/guardian/realms/lab/members/*", async (route) => {
      if (route.request().method() === "PATCH") {
        patchCount += 1
        await patchGate
      }
      return route.continue()
    })
    await page.route("**/api/guardian/realms/lab/members", async (route) => {
      if (route.request().method() === "POST") {
        addPosts += 1
        await addGate
      }
      return route.continue()
    })

    // 1. MemberAccessEdit.save unmount suppression
    await page.goto("/network/realms/lab")
    const membersList = page.getByRole("list", { name: "Members of lab" })
    await expect(membersList.getByText("t.chen")).toBeVisible()
    const chenRow = membersList.getByRole("listitem").filter({ hasText: "t.chen" })
    await chenRow.getByRole("button", { name: "Edit access for t.chen" }).click()
    const editForm = chenRow.getByRole("form", { name: "Edit access for t.chen" })
    await editForm.getByLabel("Access for t.chen").selectOption("viewer")
    const patchRespPromise = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && /\/api\/guardian\/realms\/lab\/members\//.test(r.url()),
    )
    await editForm.getByRole("button", { name: "Save" }).click()
    await expect.poll(() => patchCount).toBe(1)
    await openPage(page, "Manage")
    await expect(page.getByRole("heading", { level: 1, name: "Manage" })).toBeVisible()
    releasePatch()
    const patchResp = await patchRespPromise
    await patchResp.finished()
    await page.evaluate(() => new Promise<void>((r) => setTimeout(() => requestAnimationFrame(() => setTimeout(r, 0)), 0)))
    await expect(toast(page, /t\.chen is now a viewer in lab/)).toHaveCount(0)

    // 2. AddExistingMemberForm.submit unmount suppression
    await openPage(page, "Network", "Realms")
    await expect(page.getByRole("heading", { level: 1, name: "Realms" })).toBeVisible()
    await page.getByRole("link", { name: /^lab\b/ }).first().click()
    await expect(page.getByRole("heading", { level: 1, name: "lab" })).toBeVisible()
    await page.getByRole("button", { name: "Add member" }).click()
    const addDlg = dialog(page, "Add member to lab")
    await expect(addDlg).toBeVisible()
    await addDlg.getByLabel("Account").waitFor({ state: "visible" })
    const addRespPromise = page.waitForResponse(
      (r) => r.request().method() === "POST" && /\/api\/guardian\/realms\/lab\/members$/.test(new URL(r.url()).pathname),
    )
    await addDlg.getByRole("button", { name: "Add member" }).click()
    await expect.poll(() => addPosts).toBe(1)
    await page.keyboard.press("Escape")
    await expect(addDlg).toBeHidden()
    releaseAdd()
    const addResp = await addRespPromise
    await addResp.finished()
    await page.evaluate(() => new Promise<void>((r) => setTimeout(() => requestAnimationFrame(() => setTimeout(r, 0)), 0)))
    await expect(toast(page, /Added .* to lab\./)).toHaveCount(0)
  })
})
