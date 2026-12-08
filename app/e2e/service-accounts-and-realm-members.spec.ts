import { asRole, dialog, expect, isMobile, settle, test } from "./fixtures"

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

    // Step 2: Capabilities
    await d.getByRole("checkbox", { name: /Read PQC inventory/ }).click()
    await d.getByRole("button", { name: "Next" }).click()

    // Step 3: Realm scope
    await d.getByText("Own created sub-realms").click()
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

    // Edit scopes & description (name is immutable, never sent in PATCH)
    await listView.getByRole("button", { name: "Actions for cyber-defense-bot" }).click()
    await page.getByRole("menuitem", { name: /Edit scopes/ }).click()
    const editDialog = dialog(page, "Edit cyber-defense-bot")
    await expect(editDialog).toBeVisible()
    await editDialog.getByLabel("Description").fill("Updated SOC bot description.")
    await editDialog.getByRole("button", { name: "Save changes" }).click()

    // Disable confirmation dialog
    await listView.getByRole("button", { name: "Actions for cyber-defense-bot" }).click()
    await page.getByRole("menuitem", { name: "Disable" }).click()
    const disableDialog = dialog(page, /Disable cyber-defense-bot/)
    await expect(disableDialog).toBeVisible()
    await disableDialog.getByRole("button", { name: "Disable" }).click()

    // Rotate secret
    await listView.getByRole("button", { name: "Actions for cyber-defense-bot" }).click()
    await page.getByRole("menuitem", { name: "Rotate secret" }).click()
    const rotateDialog = dialog(page, "Rotate client secret?")
    await expect(rotateDialog).toBeVisible()
    await rotateDialog.getByRole("button", { name: "Rotate secret" }).click()

    const rotatedDialog = dialog(page, /Secret rotated for cyber-defense-bot/)
    await expect(rotatedDialog).toBeVisible()
    await rotatedDialog.getByRole("button", { name: "Done" }).click()

    // Soft-revoke
    await listView.getByRole("button", { name: "Actions for cyber-defense-bot" }).click()
    await page.getByRole("menuitem", { name: "Revoke" }).click()
    const delDialog = dialog(page, /Revoke cyber-defense-bot/)
    await expect(delDialog).toBeVisible()
    await delDialog.getByRole("button", { name: "Revoke service account" }).click()

    // Revoked row stays visible with Revoked status and no Actions menu
    await expect(listView.getByText("cyber-defense-bot")).toBeVisible()
    await expect(listView.getByRole("button", { name: "Actions for cyber-defense-bot" })).toHaveCount(0)
  })

  test("enforces auditor read-only and blocks user and manager roles", async ({ page }) => {
    for (const denied of ["user", "manager"] as const) {
      await asRole(page, denied)
      await page.goto("/manage/service-accounts")
      await expect(page.getByText("Auditor role required")).toBeVisible()
    }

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
    await page.goto("/protect/realms/lab")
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

    // Manage, Audit, Stack & compliance, and Settings are absent from navigation.
    for (const forbidden of ["Manage", "Audit", "Stack & compliance", "Settings"]) {
      await expect(page.getByRole("link", { name: forbidden, exact: true })).toHaveCount(0)
    }

    await settle(page)
    await expectAccessible()

    // Realms page shows ONLY allocated sub-realm (`lab`) — never `office`, `field`, or `guardian`.
    await page.goto("/protect/realms")
    await expect(page.getByRole("heading", { level: 1, name: "Realms" })).toBeVisible()
    await expect(page.getByRole("link", { name: /^lab\b/ }).first()).toBeVisible()
    await expect(page.getByRole("link", { name: /^office\b/ })).toHaveCount(0)
    await expect(page.getByRole("link", { name: /^field\b/ })).toHaveCount(0)
    await expectAccessible()

    // Visiting another sub-realm directly does not reveal it.
    await page.goto("/protect/realms/office")
    await expect(page.getByText("office")).toHaveCount(0)

    // Allocated sub-realm page shows standard Guardian UI and Commission node button (no Members admin panel).
    await page.goto("/protect/realms/lab")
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

    // Scoped manager can transfer node ownership to any enabled user via GET /accounts/owners.
    await page.getByRole("button", { name: "Open student-box-01" }).click()
    await page.getByRole("button", { name: "Edit owner of student-box-01" }).click()
    await expect(page.getByRole("combobox", { name: "Owner" })).toBeVisible()
    await page.getByRole("combobox", { name: "Owner" }).selectOption("0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0004")
    await page.getByRole("button", { name: "Transfer" }).click()
    await expect(page.getByText(/Thi Nguyen|t\.nguyen/).first()).toBeVisible()

    // Discover works for allocated sub-realm without global PKI/endpoints.
    await page.goto("/discover")
    await expect(page.getByRole("heading", { level: 1, name: "Discover" })).toBeVisible()
    await expect(page.getByText("TLS endpoints")).toHaveCount(0)
    await expectAccessible()

    // Global Manage/Audit/Stack routes refuse access.
    await page.goto("/manage/service-accounts")
    await expect(page.getByText(/Auditor role required/i)).toBeVisible()
    await page.goto("/deployment")
    await expect(page.getByText("Admin role required")).toBeVisible()
  })

  test("restricts guardian-auditor to Audit, Discover, and Manage read-only without Protect or Stack", async ({
    page,
  }) => {
    await asRole(page, "auditor")
    await page.goto("/overview")
    await expect(page).toHaveURL(/\/audit$/)
    await expect(page.getByRole("heading", { level: 1, name: "Audit" })).toBeVisible()
    for (const forbidden of ["Protect", "Stack & compliance", "Settings"]) {
      await expect(page.getByRole("link", { name: forbidden, exact: true })).toHaveCount(0)
    }
    await page.goto("/protect")
    await expect(page.getByText("Manager or User role required")).toBeVisible()
    await page.goto("/protect/nodes")
    await expect(page.getByText("Manager or User role required")).toBeVisible()
  })

  test("restricts guardian-user to owned nodes only and allows enrolment manifest download", async ({ page }) => {
    await asRole(page, "user")
    await page.goto("/protect/nodes")
    await expect(page.getByRole("heading", { level: 1, name: "Nodes" })).toBeVisible()
    // Owns gateway-1 (r.okafor); does NOT own gateway-2 (m.hale) or bench-1 (lab/m.hale).
    await expect(page.getByRole("button", { name: "Open gateway-1" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Open gateway-2" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Open bench-1" })).toHaveCount(0)
    // Open owned node sheet: Download manifest is available, Revoke is not.
    await page.getByRole("button", { name: "Open gateway-1" }).click()
    await expect(page.getByRole("button", { name: "Download manifest" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Revoke node" })).toHaveCount(0)
    // Unowned realm is absent.
    await page.goto("/protect/realms/lab")
    await expect(page.getByText("Realm not found")).toBeVisible()
  })
})
