import { expect, nodeSheet, test } from "./fixtures"

test.beforeEach(async ({ page }) => {
  await page.goto("/dashboard")
})

test("stat tiles lead to the list behind them", async ({ page }) => {
  await page.getByRole("button", { name: /Expiring ≤ 7 days/ }).click()
  await expect(page).toHaveURL(/\/nodes\?filter=expiring$/)
  await expect(page.getByRole("tab", { name: /Expiring/ })).toHaveAttribute("aria-selected", "true")
  await expect(page.locator("table tbody tr")).toHaveCount(3)

  await page.goBack()
  await page.getByRole("button", { name: /Active nodes/ }).click()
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
