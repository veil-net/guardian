import { DEPLOYMENT } from "@/lib/guardian/fixtures"

import { asRole, dialog, expect, productsOff, test } from "./fixtures"

test.describe("settings", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/settings")
  })

  test("each section names where its values are set", async ({ page }) => {
    const sections = page.getByRole("tablist", { name: "Settings sections" })
    // The realm credential first: its time left, its facts, and how a new one is put in place on the host.
    await expect(sections.getByRole("tab", { name: "Realm credential" })).toHaveAttribute("aria-selected", "true")
    await expect(page.getByText("guardian_seal_key")).toBeVisible()
    await expect(page.getByRole("row", { name: /^Delegation depth/ })).toContainText("pathLen 1")
    await expect(page.getByRole("row", { name: /^Tier\b/ })).toHaveCount(0)
    await expect(page.getByRole("row", { name: /^Root key/ })).toContainText("Sealed · AES-256-GCM")
    const replace = page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: "Replace the realm credential" }) })
    await expect(replace.getByText("docker compose restart api")).toBeVisible()
    await expect(replace.getByRole("button", { name: "Copy command: docker compose restart api" })).toBeVisible()

    await sections.getByRole("tab", { name: "General" }).click()
    await expect(page).toHaveURL(/\/settings\?section=general$/)
    await expect(page.getByText("GUARDIAN_BIND_ADDR · secrets/.env")).toBeVisible()
    await sections.getByRole("tab", { name: "Node credentials" }).click()
    await expect(page.getByText("GUARDIAN_NODE_CREDENTIAL_DAYS")).toBeVisible()
    await sections.getByRole("tab", { name: "Telemetry" }).click()
    await expect(page.getByRole("row", { name: /^Metrics store/ })).toContainText("prometheus:9090 Up")
    // How long the flow store keeps a record, as the API says it is set: the fixtures' is not the default (14).
    await expect(page.getByRole("row", { name: /^Flow records/ })).toContainText(`${DEPLOYMENT.recordRetentionDays} days`)
    await expect(page.getByText("GUARDIAN_RECORD_RETENTION_DAYS · secrets/.env")).toBeVisible()
  })

  test("a section needing attention is marked, for a screen reader too", async ({ page }) => {
    const sections = page.getByRole("tablist", { name: "Settings sections" })
    // 25 days left on the realm credential; a Node.js image that is not FIPS-validated.
    await expect(sections.getByRole("tab", { name: "Realm credential, expires within 30 days" })).toBeVisible()
    await expect(sections.getByRole("tab", { name: "General, 1 item needs attention" })).toBeVisible()
    await page.goto("/settings?section=general")
    await expect(page.getByRole("row", { name: /^Node\.js base image/ })).toContainText("Not FIPS-validated")
  })

  test("sections are reachable with the arrow keys", async ({ page }) => {
    const sections = page.getByRole("tablist", { name: "Settings sections" })
    await sections.getByRole("tab", { name: "General" }).focus()
    await page.keyboard.press("ArrowRight")
    await page.keyboard.press("Enter")
    await expect(sections.getByRole("tab", { name: "Identity" })).toHaveAttribute("aria-selected", "true")
  })

  test("identity manages accounts directly in Guardian without linking out to Keycloak", async ({ page }) => {
    await page.getByRole("tab", { name: "Identity" }).click()
    await expect(page.getByRole("row", { name: /^Idle sign-out/ })).toContainText("15 min")
    const link = page.getByRole("link", { name: /Manage people/ })
    await expect(link).toHaveAttribute("href", "/manage/people")
    await expect(page.getByRole("link", { name: /Keycloak/i })).toHaveCount(0)
    // Group mapping is a brokered-mode concern.
    await expect(page.getByText("Group mapping")).toHaveCount(0)
  })
})

test("General says which products the console shows, as the host set them, and changes none", async ({ page }) => {
  await productsOff(page, "protect")
  await page.goto("/settings?section=general")
  await expect(page.getByRole("row", { name: /^Protect/ })).toContainText("Off")
  await expect(page.getByRole("row", { name: /^Protect/ })).toContainText("GUARDIAN_PROTECT · secrets/.env")
  await expect(page.getByRole("row", { name: /^Audit/ })).toContainText("On")
  await expect(page.getByRole("row", { name: /^Audit/ })).toContainText("GUARDIAN_AUDIT · secrets/.env")
  await expect(page.getByRole("row", { name: /^Data/ })).toContainText("On")
  await expect(page.getByRole("row", { name: /^Data/ })).toContainText("GUARDIAN_DATA · secrets/.env")
  await expect(page.getByRole("row", { name: /^Ingress/ })).toContainText("Direct")
  // Read-only: set on the host and applied by setup.sh, so nothing here edits them.
  for (const k of ["Protect", "Audit", "Data", "Ingress"])
    await expect(page.getByRole("row", { name: new RegExp(`^${k}`) }).getByRole("button", { name: /^(Edit|Change)/ })).toHaveCount(0)
})

test.describe("stack & compliance", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/deployment")
  })

  test("the checklist verifies steps automatically and completes bootstrap-admin directly inside Guardian", async ({ page }) => {
    // 4 API-verified steps complete in fixtures (credential, genesis, telemetry, user accounts > 1);
    // 2 remaining (bootstrap-admin, FIPS Node.js base image).
    await expect(page.getByRole("img", { name: "Complete", exact: true })).toHaveCount(4)
    await expect(page.getByRole("img", { name: "Not verified", exact: true })).toHaveCount(2)
    const setup = page.getByRole("region", { name: "Stack status" }).getByRole("group", { name: "Setup · Post-install" })
    await expect(setup).toContainText("4of 6 steps complete")
    // Standalone: there is no upstream identity provider to lose, and zero external Keycloak links.
    await expect(page.getByText("Test the IdP outage procedure")).toHaveCount(0)
    await expect(page.getByRole("link", { name: /Open Keycloak/i })).toHaveCount(0)

    // Complete bootstrap-admin replacement right inside Guardian UI (3-step wizard).
    await page.getByRole("button", { name: "Replace bootstrap admin" }).click()
    const d = dialog(page, "Replace bootstrap admin")
    await expect(d).toBeVisible()
    await d.getByLabel("Current bootstrap password").fill("setup-bootstrap-pass")
    await d.getByRole("button", { name: "Next" }).click()
    await d.getByLabel("Permanent break-glass username").fill("secops-bg")
    await d.getByLabel("Permanent break-glass password").fill("Permanent-Break-Glass-Pass-1!")
    await d.getByRole("button", { name: "Next" }).click()
    await d.getByRole("button", { name: "Replace bootstrap admin" }).click()

    await expect(page.getByRole("img", { name: "Complete", exact: true })).toHaveCount(5)
    await expect(setup).toContainText("5of 6 steps complete")

    // Settings → Identity reflects the configured break-glass admin.
    await page.goto("/settings?section=identity")
    await expect(page.getByRole("row", { name: /^Break-glass account/ })).toContainText("Configured")
  })

  test("non-admin roles cannot access Stack & compliance or Settings", async ({ page }) => {
    for (const role of ["manager", "auditor", "user"] as const) {
      await asRole(page, role)
      await page.goto("/deployment")
      await expect(page.getByText("Admin role required")).toBeVisible()
      await page.goto("/settings")
      await expect(page.getByText("Admin role required")).toBeVisible()
    }
  })

  test("one published port, and the known gap, are stated", async ({ page }) => {
    // caddy on 443 and nothing else: every other row is reached through it, or not at all.
    const exposure = page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: "Network exposure" }) })
    await expect(exposure.getByRole("cell", { name: "443", exact: true })).toBeVisible()
    await expect(exposure.getByRole("cell", { name: "—", exact: true })).toHaveCount(2)
    const compliance = page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: "Compliance" }) })
    await expect(compliance).toContainText("SC-8TLS terminates at caddy")
    await expect(compliance.getByRole("button", { name: "About the SC-8 gap" })).toBeVisible()
  })
})
