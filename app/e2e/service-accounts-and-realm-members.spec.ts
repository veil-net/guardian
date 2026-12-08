import { asRole, dialog, expect, isMobile, settle, test } from "./fixtures"

test.describe("service accounts", () => {
  test("lists service accounts, creates one via the 4-step wizard, rotates secret, and deletes it", async ({
    page,
    expectAccessible,
  }) => {
    await page.goto("/manage/service-accounts")
    await expect(page.getByRole("heading", { level: 1, name: "Service accounts" })).toBeVisible()
    await expect(page.getByText("https://guardian.example.gov/mcp")).toBeVisible()
    const listView = isMobile(page) ? page.getByRole("list", { name: "Service accounts" }) : page.getByRole("table")
    await expect(listView.getByText("SOC Flow Analyst")).toBeVisible()
    await expect(listView.getByText("Sandbox Provisioner")).toBeVisible()
    await expectAccessible()

    // Create via 4-step wizard
    await page.getByRole("button", { name: "Create service account" }).click()
    const d = dialog(page, "Create service account")
    await expect(d).toBeVisible()
    await d.getByLabel("Name").fill("Cyber Defense Bot")
    await d.getByLabel("Description").fill("Monitors overlay flows and alerts on anomalies.")
    await d.getByRole("button", { name: "Next" }).click()

    // Step 2: Capabilities (realms:read & telemetry:read pre-selected; add inventory:read)
    await d.getByRole("checkbox", { name: /Read PQC inventory/ }).click()
    await d.getByRole("button", { name: "Next" }).click()

    // Step 3: Realm scope (choose Own created sub-realms)
    await d.getByText("Own created sub-realms").click()
    await d.getByRole("button", { name: "Next" }).click()

    // Step 4: Review & Submit
    await expect(d.getByText("Cyber Defense Bot")).toBeVisible()
    await d.getByRole("button", { name: "Create service account" }).click()

    // ShownOnce secret dialog + MCP JSON snippet
    const secretDialog = dialog(page, /Service account Cyber Defense Bot created/)
    await expect(secretDialog).toBeVisible()
    await expect(secretDialog.getByText(/Shown once/)).toBeVisible()
    await expect(secretDialog.getByText(/mcpServers/)).toBeVisible()
    await secretDialog.getByRole("button", { name: "Done" }).click()

    await expect(listView.getByText("Cyber Defense Bot")).toBeVisible()

    // Rotate secret
    await listView.getByRole("button", { name: "Actions for Cyber Defense Bot" }).click()
    await page.getByRole("menuitem", { name: "Rotate secret" }).click()
    const rotateDialog = dialog(page, "Rotate client secret?")
    await expect(rotateDialog).toBeVisible()
    await rotateDialog.getByRole("button", { name: "Rotate secret" }).click()

    const rotatedDialog = dialog(page, /Secret rotated for Cyber Defense Bot/)
    await expect(rotatedDialog).toBeVisible()
    await rotatedDialog.getByRole("button", { name: "Done" }).click()

    // Delete
    await listView.getByRole("button", { name: "Actions for Cyber Defense Bot" }).click()
    await page.getByRole("menuitem", { name: "Delete" }).click()
    const delDialog = dialog(page, /Delete Cyber Defense Bot/)
    await expect(delDialog).toBeVisible()
    await delDialog.getByRole("button", { name: "Delete service account" }).click()

    await expect(listView.getByText("Cyber Defense Bot")).toHaveCount(0)
  })

  test("enforces auditor read-only and blocks user role", async ({ page }) => {
    await asRole(page, "user")
    await page.goto("/manage/service-accounts")
    await expect(page.getByText("Auditor role required")).toBeVisible()

    await asRole(page, "auditor")
    await page.goto("/manage/service-accounts")
    const listView = isMobile(page) ? page.getByRole("list", { name: "Service accounts" }) : page.getByRole("table")
    await expect(listView.getByText("SOC Flow Analyst")).toBeVisible()
    await expect(page.getByRole("button", { name: "Create service account" })).toHaveCount(0)
  })
})

test.describe("sub-realm members and scoped shell", () => {
  test("manages sub-realm members and provisions a standalone scoped account", async ({ page, expectAccessible }) => {
    await page.goto("/protect/realms/lab")
    await expect(page.getByRole("heading", { level: 1, name: "lab" })).toBeVisible()
    await expect(page.getByText("t.chen")).toBeVisible()
    await expectAccessible()

    // Provision a new scoped account
    await page.getByRole("button", { name: "Provision account" }).click()
    const d = dialog(page, "Provision scoped account")
    await expect(d).toBeVisible()
    await d.getByLabel("Username").fill("learner-01")
    await d.getByLabel("First name").fill("Ada")
    await d.getByLabel("Last name").fill("Lovelace")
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

  test("renders stripped RealmShell for guardian-realm-member and isolates assigned sub-realm", async ({
    page,
    expectAccessible,
  }) => {
    await asRole(page, "realm-member")
    // Global route redirects to /realm
    await page.goto("/overview")
    await expect(page).toHaveURL(/\/realm$/)
    await expect(page.getByRole("heading", { level: 1, name: "lab" })).toBeVisible()
    await expect(page.getByText("Operator")).toBeVisible()

    // No global navigation products exist
    for (const forbidden of ["Discover", "Manage", "Audit", "Settings"]) {
      await expect(page.getByRole("link", { name: forbidden, exact: true })).toHaveCount(0)
    }

    await settle(page)
    await expectAccessible()

    // Operator can commission a node in their assigned sub-realm and get a manifest
    await page.getByRole("button", { name: "Commission node" }).click()
    const c = dialog(page, /Commission node in lab/)
    await expect(c).toBeVisible()
    await c.getByLabel("Node name").fill("student-box-01")
    await c.getByRole("button", { name: "Commission node" }).click()

    const m = dialog(page, /Enrolment manifest for student-box-01/)
    await expect(m).toBeVisible()
    await expect(m.getByText(/Shown once/)).toBeVisible()
    await m.getByRole("button", { name: "Done" }).click()

    if (isMobile(page)) {
      await expect(page.getByText("student-box-01").first()).toBeVisible()
    } else {
      await expect(page.getByRole("cell", { name: /^student-box-01 / })).toBeVisible()
    }
  })
})
