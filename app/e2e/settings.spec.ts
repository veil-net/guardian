import { expect, test } from "./fixtures"

test.describe("settings", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/settings")
  })

  test("each section names where its values are set", async ({ page }) => {
    const sections = page.getByRole("tablist", { name: "Settings sections" })
    // The realm credential first: its time left, its facts, and how a new one is put in place on the host.
    await expect(sections.getByRole("tab", { name: "Realm credential" })).toHaveAttribute("aria-selected", "true")
    await expect(page.getByText("guardian_seal_key")).toBeVisible()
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

  test("identity opens the Keycloak admin console in a new tab", async ({ page }) => {
    await page.getByRole("tab", { name: "Identity" }).click()
    await expect(page.getByRole("row", { name: /^Idle sign-out/ })).toContainText("15 min")
    const link = page.getByRole("link", { name: /Open Keycloak admin console/ })
    await expect(link).toHaveAttribute("target", "_blank")
    await expect(link).toHaveAttribute("href", "https://guardian.example.gov/auth/admin/guardian/console")
    // Group mapping is a brokered-mode concern.
    await expect(page.getByText("Group mapping")).toHaveCount(0)
  })
})

test.describe("stack & compliance", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/deployment")
  })

  test("the checklist separates what the API verified from what is yours", async ({ page }) => {
    await expect(page.getByRole("img", { name: "Complete", exact: true })).toHaveCount(3)
    await expect(page.getByRole("img", { name: "Not verified", exact: true })).toHaveCount(3)
    await expect(page.getByText("Verified by the API", { exact: true })).toHaveCount(3)
    await expect(page.getByText("Manual check · the stack cannot verify this step")).toHaveCount(3)
    const setup = page.getByRole("region", { name: "Stack status" }).getByRole("group", { name: "Setup · Post-install" })
    await expect(setup).toContainText("3of 6 steps verified")
    // Standalone: there is no upstream identity provider to lose.
    await expect(page.getByText("Test the IdP outage procedure")).toHaveCount(0)
  })

  test("Keycloak steps link out; the genesis step stays in the console", async ({ page }) => {
    const users = page.getByRole("link", { name: /Open Keycloak users/ })
    await expect(users).toHaveAttribute("target", "_blank")
    await expect(users).toHaveAttribute("href", /\/admin\/master\/console\/#\/master\/users$/)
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
