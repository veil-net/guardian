import { dialog, expect, expectRefusal, nodeSheet, test } from "./fixtures"

test.beforeEach(async ({ page }) => {
  await page.goto("/dashboard")
})

test("stat tiles lead to the list behind them", async ({ page }) => {
  await page.getByRole("link", { name: /Expiring ≤ 7 days/ }).click()
  await expect(page).toHaveURL(/\/nodes\?filter=expiring$/)
  await expect(page.getByRole("tab", { name: /Expiring/ })).toHaveAttribute("aria-selected", "true")
  await expect(page.locator("table tbody tr")).toHaveCount(3)

  await page.goBack()
  await page.getByRole("link", { name: /Active nodes/ }).click()
  await expect(page).toHaveURL(/\/nodes$/)
})

test("the bootstrap-admin question can be dismissed or followed", async ({ page }) => {
  const banner = page.getByRole("alert").filter({ hasText: "Has bootstrap-admin been disabled?" })
  await expect(banner).toBeVisible()
  await banner.getByRole("button", { name: "Dismiss" }).click()
  await expect(banner).toBeHidden()

  await page.reload()
  await page.getByRole("link", { name: "Post-install steps" }).click()
  await expect(page).toHaveURL(/\/deployment$/)
})

test("the runway lists the soonest credentials first and opens a node", async ({ page }) => {
  const runway = page.locator("[data-slot=card]").filter({ hasText: "Credential runway" }).getByRole("listitem")
  await expect(runway).toHaveCount(7)
  await expect(runway.first()).toContainText("rugged-04")
  await expect(runway.first()).toContainText("expired")
  await runway.first().getByRole("button").click()
  await expect(nodeSheet(page, "rugged-04")).toBeVisible()
  await expect(nodeSheet(page, "rugged-04")).toContainText("days since it expired")
})

test("the renewals chart draws both series and explains a bar on hover @desktop", async ({ page }) => {
  const chart = page.locator("[data-slot=chart]").first()
  await expect(chart.locator(".recharts-bar-rectangle")).not.toHaveCount(0)
  const bars = chart.locator(".recharts-bar-rectangle path")
  await bars.nth(10).hover()
  await expect(chart.locator(".recharts-tooltip-wrapper")).toContainText("renewed")
})

test("system health reports each service", async ({ page }) => {
  const health = page.locator("[data-slot=card]").filter({ hasText: "System health" })
  for (const s of ["postgres", "keycloak", "anchord", "metrics"]) await expect(health.getByText(s, { exact: true })).toBeVisible()
  await expect(health.getByText("GET /health/ready · 200")).toBeVisible()
})

test("a signer that keeps failing is said, and the console stays up to read the fleet", async ({ page }) => {
  // Not ready is a 503 with what is down in it, as the API answers it.
  expectRefusal(page, 503)
  await page.route("**/api/guardian/health/ready", (route) =>
    route.fulfill({
      status: 503,
      json: {
        status: "down",
        checks: { database: { status: "up", latencyMs: 2 }, jwks: { status: "up", latencyMs: 11 }, anchord: { status: "down" } },
      },
    })
  )
  await page.reload()

  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible()
  await expect(page.getByRole("alert").filter({ hasText: "The signer keeps failing." })).toBeVisible()
  const health = page.locator("[data-slot=card]").filter({ hasText: "System health" })
  await expect(health.getByText("GET /health/ready · 503")).toBeVisible()
  await expect(health.getByRole("img", { name: "down" })).toHaveCount(1)
  await expect(health.getByText("2 ms")).toBeVisible()
  await expect(health.getByText("11 ms")).toBeVisible()

  // Nothing can be signed, and the dialog says so rather than trying.
  await page.getByRole("button", { name: "Commission node" }).click()
  const form = dialog(page, "Commission a node")
  await expect(form.getByRole("alert")).toContainText("The signer has stopped")
  await expect(form.getByRole("button", { name: "Next" })).toBeDisabled()
})
