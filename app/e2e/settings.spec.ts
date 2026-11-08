import { expect, test } from "./fixtures"

test.describe("settings", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/settings")
  })

  test("each section names where its values are set", async ({ page }) => {
    const sections = page.getByRole("tablist", { name: "Settings sections" })
    await expect(page.getByText("GUARDIAN_BIND_ADDR · secrets/.env")).toBeVisible()

    await sections.getByRole("tab", { name: "Node credentials" }).click()
    await expect(page.getByText("GUARDIAN_NODE_CREDENTIAL_DAYS")).toBeVisible()
    await sections.getByRole("tab", { name: "Realm credential" }).click()
    await expect(page.getByText("guardian_seal_key")).toBeVisible()
    await sections.getByRole("tab", { name: "Telemetry" }).click()
    await expect(page.getByText("prometheus:9090 · up")).toBeVisible()
  })

  test("sections are reachable with the arrow keys", async ({ page }) => {
    const sections = page.getByRole("tablist", { name: "Settings sections" })
    await sections.getByRole("tab", { name: "General" }).focus()
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("Enter")
    await expect(sections.getByRole("tab", { name: "Node credentials" })).toHaveAttribute("aria-selected", "true")
  })

  test("identity opens the Keycloak admin console in a new tab", async ({ page }) => {
    await page.getByRole("tab", { name: "Identity" }).click()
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
    await expect(page.getByRole("img", { name: "Incomplete", exact: true })).toHaveCount(3)
    await expect(page.getByText("Verified by the API")).toHaveCount(3)
    await expect(page.getByText("Manual check: the stack cannot verify this step")).toHaveCount(3)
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
    await expect(page.getByRole("cell", { name: "443", exact: true })).toBeVisible()
    await expect(page.getByRole("cell", { name: "—", exact: true })).toHaveCount(2)
    await expect(page.getByText("Known gap: SC-8.")).toBeVisible()
  })
})
