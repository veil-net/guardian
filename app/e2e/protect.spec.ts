import type { Page } from "@playwright/test"

import { asRole, dialog, expect, expectRefusal, isMobile, nodeSheet, test } from "./fixtures"

/**
 * Protect's overview: the overlay at a glance, its realms and machines on a
 * map, how they reach each other, the last hour, what machines run, what needs
 * care, the latest control activity, and this guardian's realm credential,
 * renewals and health.
 */
test.beforeEach(async ({ page }) => {
  await page.goto("/protect")
})

/** A panel by its title; a title may carry its tip's name after it. */
const card = (page: Page, title: string) =>
  page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: new RegExp(`^${title}( About|$)`) }) })
const glance = (page: Page) => page.getByRole("region", { name: "At a glance" })

test("the figures at a glance lead to the list behind each", async ({ page }) => {
  const figures = glance(page)
  await expect(figures).toContainText("15of 17")
  await expect(figures).toContainText("2 not heard from")
  await expect(figures).toContainText("2 within 7 days, 1 expired")

  await figures.getByRole("link", { name: "Credentials needing care" }).click()
  await expect(page).toHaveURL(/\/protect\/machines\?filter=expiring$/)
  await expect(page.getByRole("tab", { name: /Expiring/ })).toHaveAttribute("aria-selected", "true")
  if (!isMobile(page)) await expect(page.locator("table tbody tr")).toHaveCount(3)

  await page.goBack()
  await glance(page).getByRole("link", { name: "Connected" }).click()
  await expect(page).toHaveURL(/\/protect\/machines\?filter=silent$/)
  await expect(page.getByRole("tab", { name: /Not heard from/ })).toHaveAttribute("aria-selected", "true")

  await page.goBack()
  await glance(page).getByRole("link", { name: "Blocks in force" }).click()
  await expect(page).toHaveURL(/\/protect\/access$/)
  await expect(page.getByRole("heading", { level: 1, name: "Access" })).toBeVisible()
})

test("the map shows each realm with its machines, and a machine opens from it", async ({ page }) => {
  const map = card(page, "Network map")
  for (const realm of ["guardian", "office", "field", "lab"])
    await expect(map.getByRole("link", { name: realm, exact: true })).toBeVisible()
  // Only the machines in service: rugged-05 is revoked, and counted.
  const field = map.getByRole("list", { name: "Machines in field" })
  await expect(field.getByRole("button")).toHaveCount(5)
  await expect(map).toContainText("4 of 5 connected · 1 revoked")
  // A sub-realm whose delegation runs out soon says so.
  await expect(map).toContainText("Realm credential: 7 days")
  // Each chip's state is in its name, and the key says what the dots mean.
  await expect(field.getByRole("button", { name: /^Open rugged-04\W+credential expired, or blocked$/ })).toBeVisible()
  await expect(map.getByRole("list", { name: "Key" })).toContainText("Not heard from")

  await field.getByRole("button", { name: /^Open uplink-1/ }).click()
  await expect(nodeSheet(page, "uplink-1")).toBeVisible()
  await page.keyboard.press("Escape")
  await map.getByRole("link", { name: "lab", exact: true }).click()
  await expect(page).toHaveURL(/\/protect\/realms\/lab$/)
})

test("how machines reach each other, and the relayed ones by name", async ({ page }) => {
  const reach = card(page, "How machines reach each other")
  const bars = reach.getByRole("list", { name: "Machines by how they are reached" })
  await expect(bars.getByRole("listitem")).toHaveCount(3)
  await expect(bars.getByRole("listitem").filter({ hasText: "Public address" })).toContainText("3")
  await expect(reach).toContainText("Relayed:")
  await expect(reach).toContainText("1380–1420")
})

test("the last hour is drawn summed across every realm, and what machines run is listed", async ({ page }) => {
  await expect(card(page, "Last hour").locator("[data-slot=chart] .recharts-line")).toHaveCount(2)
  await expect(glance(page).getByRole("img", { name: /^Connections over the last hour/ })).toBeVisible()
  const stack = card(page, "What machines run")
  await expect(stack).toContainText("7 builds served · updates on")
  await expect(stack).toContainText("Admin node answering in all 4 realms")
  await expect(stack).toContainText("16 of 17 machines export to it")
  await expect(stack).toContainText("Block, compartments and networks")
})

test("the machines that need care come worst first, and each opens", async ({ page }) => {
  const care = page.getByRole("list", { name: "Machines that need care" }).getByRole("listitem")
  await expect(care).toHaveCount(4)
  await expect(care.first()).toContainText("rugged-04")
  await expect(care.first()).toContainText("expired")
  await expect(care.last()).toContainText("No export")
  await care.first().getByRole("button").click()
  await expect(nodeSheet(page, "rugged-04")).toBeVisible()
  await expect(nodeSheet(page, "rugged-04")).toContainText("days since it expired")
})

test("the latest control activity, every realm's, leads to Access", async ({ page }) => {
  const activity = card(page, "Control activity")
  await expect(activity.getByRole("listitem")).toHaveCount(1)
  await expect(activity).toContainText("r.okafor blocked rugged-05 · done")
  await activity.getByRole("link", { name: "Access" }).click()
  await expect(page).toHaveURL(/\/protect\/access$/)
})

test("the renewals chart draws both series and explains a bar on hover @desktop", async ({ page }) => {
  const chart = card(page, "Node renewals").locator("[data-slot=chart]")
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

test("a user sees the overlay, and nothing from a record a user may not read", async ({ page }) => {
  await asRole(page, "user")
  // Leave the admin's page first: its poll would otherwise land in the record
  // below. Every request of the user's page is counted, from its first load.
  await page.goto("about:blank")
  const asked: string[] = []
  page.on("request", (r) => asked.push(new URL(r.url()).pathname))
  await page.goto("/protect")
  await expect(page.getByRole("heading", { level: 1, name: "Protect" })).toBeVisible()
  await expect(card(page, "Network map")).toBeVisible()
  await expect(glance(page)).not.toContainText("Renewals refused")
  await expect(card(page, "Control activity")).toHaveCount(0)
  await expect(card(page, "Node renewals")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Commission node" })).toHaveCount(0)
  expect(
    asked.filter((p) => p.startsWith("/api/guardian/") && /\/(control-events|renewals|accounts)\b/.test(p)),
    "records a user may not read"
  ).toEqual([])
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

  await expect(page.getByRole("heading", { level: 1, name: "Protect" })).toBeVisible()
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
