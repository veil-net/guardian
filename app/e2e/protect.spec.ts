import type { Page } from "@playwright/test"

import { asRole, dialog, expect, expectRefusal, isMobile, nodeSheet, test } from "./fixtures"

/**
 * Protect's overview: the overlay at a glance as figure tiles, the nodes that
 * need attention beside the realm credential, its realms and machines on a
 * map with how they are reached, the last hour and the latest control
 * activity. What runs the fleet is on Stack & compliance.
 */
test.beforeEach(async ({ page }) => {
  await page.goto("/protect")
})

/** A panel by its title; a title may carry its tip's name after it. */
const card = (page: Page, title: string) =>
  page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: new RegExp(`^${title}( About|$)`) }) })
const glance = (page: Page) => page.getByRole("region", { name: "Fleet at a glance" })
const tile = (page: Page, name: string) => glance(page).getByRole("group", { name })

test("the figures at a glance lead to the list behind each", async ({ page }) => {
  // Every node in service is in the 18; the phone that is switched off is away, apart from the two not reporting.
  await expect(tile(page, "Nodes · Fleet")).toContainText("15of 18 nodes reporting")
  await expect(tile(page, "Nodes · Fleet")).toContainText("2not reporting")
  await expect(tile(page, "Nodes · Fleet")).toContainText("1away")
  await expect(tile(page, "Nodes · Fleet").getByRole("img")).toHaveAccessibleName("15 connected, 2 not reporting, 1 away")
  await expect(tile(page, "Nodes · Fleet")).toContainText("1block in force")
  // Its credential is past its date, and that is lapsed, not expired: three need attention, as before it joined.
  await expect(tile(page, "Nodes · Node credentials")).toContainText("3of 18 need attention")
  await expect(tile(page, "Nodes · Node credentials")).toContainText("1expired")
  await expect(tile(page, "Nodes · Node credentials")).toContainText("2expire within 7 days")
  await expect(tile(page, "Nodes · Node credentials")).toContainText("1lapsed")
  await expect(tile(page, "Nodes · Node credentials").getByRole("img")).toHaveAccessibleName("1 expired, 2 expire within 7 days, 14 healthy, 1 lapsed")
  await expect(tile(page, "Renewals · Last 24 h")).toContainText("4refused of 305 attempts")

  await tile(page, "Nodes · Node credentials").getByRole("link", { name: /^Expiring/ }).click()
  await expect(page).toHaveURL(/\/protect\/nodes\?filter=expiring$/)
  await expect(page.getByRole("tab", { name: /Expiring/ })).toHaveAttribute("aria-selected", "true")
  if (!isMobile(page)) await expect(page.locator("table tbody tr")).toHaveCount(3)

  await page.goBack()
  await tile(page, "Nodes · Fleet").getByRole("link", { name: "Nodes" }).click()
  await expect(page).toHaveURL(/\/protect\/nodes\?filter=silent$/)
  await expect(page.getByRole("tab", { name: /Not reporting/ })).toHaveAttribute("aria-selected", "true")

  await page.goBack()
  await tile(page, "Overlay · Traffic now").getByRole("link", { name: "Telemetry" }).click()
  await expect(page).toHaveURL(/\/protect\/telemetry$/)
  await expect(page.getByRole("heading", { level: 1, name: "Telemetry" })).toBeVisible()
})

test("the map shows each realm with its machines, and a machine opens from it", async ({ page }) => {
  const map = card(page, "Network map")
  for (const realm of ["guardian", "office", "field", "lab"])
    await expect(map.getByRole("link", { name: realm, exact: true })).toBeVisible()
  // Only the machines in service: rugged-05 is revoked, and counted.
  const field = map.getByRole("list", { name: "Nodes in field" })
  await expect(field.getByRole("button")).toHaveCount(6)
  await expect(map).toContainText("4of 6 connected · 1 away1 revoked")
  // A sub-realm's delegation is a meter, with its days; one that runs out soon has its mark.
  await expect(map.getByRole("progressbar", { name: "lab delegation remaining" })).toBeVisible()
  await expect(map).toContainText("7 d1 Oct")
  // Each node's state and its credential are in its name, and the key says what the dots mean.
  await expect(field.getByRole("button", { name: /^Open rugged-04 · Not reporting\s*Expired credential left$/ })).toBeVisible()
  // A phone that is switched off is away, and its credential past its date lapsed: neither in a critical colour.
  await expect(field.getByRole("button", { name: /^Open phone-ana · Away\s*Lapsed credential left$/ })).toBeVisible()
  await expect(map.getByRole("list", { name: "Map legend" })).toContainText("Not reporting or away")

  await field.getByRole("button", { name: /^Open uplink-1/ }).click()
  await expect(nodeSheet(page, "uplink-1")).toBeVisible()
  await page.keyboard.press("Escape")
  await map.getByRole("link", { name: "lab", exact: true }).click()
  await expect(page).toHaveURL(/\/protect\/realms\/lab$/)
})

test("how machines are reached is the map's footer, the relayed through genesis nodes", async ({ page }) => {
  const map = card(page, "Network map")
  await expect(map).toContainText("Reached: 3 public address · 8 cone NAT · 4 symmetric NAT, relayed through genesis nodes")
  await expect(map.getByRole("list", { name: "Nodes in guardian" }).getByRole("button", { name: /^Open genesis-1 · public · relays \d+/ })).toBeVisible()
  await expect(tile(page, "Overlay · Traffic now")).toContainText("1380–1420overlay MTU")
})

test("the last hour is drawn summed across every realm, and what machines run is on Stack & compliance", async ({ page }) => {
  await expect(card(page, "Last hour").locator("[data-slot=chart] .recharts-line")).toHaveCount(2)
  await expect(glance(page).getByRole("img", { name: /^Connections over the last hour/ })).toBeVisible()
  await expect(card(page, "Telemetry pipeline")).toHaveCount(0)
  await page.getByRole("main").getByRole("link", { name: "Stack & compliance" }).click()
  await expect(page).toHaveURL(/\/deployment$/)
  const status = page.getByRole("region", { name: "Stack status" })
  await expect(status.getByRole("group", { name: "conflux · Release served" })).toContainText("7builds of cd4a1fb")
  await expect(page.locator("#conflux")).toContainText("· hourly")
  await expect(card(page, "Telemetry pipeline")).toContainText("In-band telemetry: the admin node answers in 4 of 4 realms.")
  await expect(status.getByRole("group", { name: "Telemetry · Export" })).toContainText("17of 18 nodes exporting")
  // Control from this console is Settings' realm control now, with the powers that permit it.
  await page.goto("/settings?section=control")
  await expect(page.getByRole("row", { name: /^Console control/ })).toContainText("On")
})

test("the machines that need care come worst first, grouped by severity, and each opens", async ({ page }) => {
  const care = page.getByRole("region", { name: "Nodes needing attention" })
  await expect(care).toContainText("4 nodes")
  await expect(care.getByRole("heading", { level: 3 })).toHaveText(["Critical1", "High2", "Low1"])
  const items = care.getByRole("listitem")
  await expect(items).toHaveCount(4)
  // The phone is away and its credential lapsed: it renews on its next start, and needs nobody.
  await expect(items.filter({ hasText: "phone-ana" })).toHaveCount(0)
  await expect(items.first()).toContainText("rugged-04")
  await expect(items.first()).toContainText("Expired")
  await expect(items.last()).toContainText("Commissioned without telemetry export")
  await items.first().getByRole("button").first().click()
  await expect(nodeSheet(page, "rugged-04")).toBeVisible()
  await expect(nodeSheet(page, "rugged-04")).toContainText("days since it expired")
})

test("the latest control activity, every realm's, leads to Access", async ({ page }) => {
  const activity = card(page, "Control activity")
  await expect(activity.getByRole("listitem")).toHaveCount(1)
  await expect(activity).toContainText("r.okafor blocked rugged-05")
  await expect(activity.getByRole("listitem")).toContainText("Done")
  await activity.getByRole("link", { name: "Access" }).click()
  await expect(page).toHaveURL(/\/protect\/access$/)
})

test("the platform services report each service on Stack & compliance", async ({ page }) => {
  await page.goto("/deployment")
  const health = card(page, "Platform services")
  for (const s of ["postgres", "keycloak", "anchord", "metrics"]) await expect(health.getByRole("row", { name: new RegExp(`^${s} `) })).toBeVisible()
  await expect(health.getByText("GET /health/ready · 200")).toBeVisible()
  await expect(health.getByRole("row", { name: /^postgres/ })).toContainText("Up")
})

test("an API that stops answering is said, not shown as it last answered", async ({ page }) => {
  await page.clock.install()
  await page.goto("/deployment")
  const health = card(page, "Platform services")
  await expect(health.getByText("GET /health/ready · 200")).toBeVisible()
  await expect(health.getByRole("row", { name: /^anchord/ })).toContainText("Up")

  // The BFF's answer while the API is out of reach: a 503 with no checks in it.
  expectRefusal(page, 503)
  await page.route("**/api/guardian/health/ready", (route) =>
    route.fulfill({ status: 503, json: { message: "The API cannot be reached. Try again in a moment." } })
  )
  // Past the console's staleTime, and back to the window: the reads are asked again.
  await page.clock.fastForward("02:00")
  await Promise.all([
    page.waitForResponse("**/api/guardian/health/ready"),
    page.evaluate(() => window.dispatchEvent(new Event("visibilitychange"))),
  ])
  await expect(health.getByText("GET /health/ready · No response")).toBeVisible()
  for (const s of ["postgres", "keycloak", "anchord"]) await expect(health.getByRole("row", { name: new RegExp(`^${s} `) })).toContainText("Unknown")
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
  await expect(glance(page).getByRole("group", { name: /^Renewals/ })).toHaveCount(0)
  await expect(card(page, "Control activity")).toHaveCount(0)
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
  await expect(page.getByRole("alert").filter({ hasText: "Signer unavailable." })).toBeVisible()
  await page.goto("/deployment")
  const health = card(page, "Platform services")
  await expect(health.getByText("GET /health/ready · 503")).toBeVisible()
  await expect(health.getByRole("row", { name: /^anchord/ })).toContainText("Down")
  await expect(health.getByRole("row").filter({ hasText: "Down" })).toHaveCount(1)
  await expect(health.getByText("2 ms")).toBeVisible()
  await expect(health.getByText("11 ms")).toBeVisible()

  // Nothing can be signed, and the dialog says so rather than trying.
  await page.goto("/protect")
  await page.getByRole("button", { name: "Commission node" }).click()
  const form = dialog(page, "Commission node")
  await expect(form.getByRole("alert")).toContainText("The signer is down")
  await expect(form.getByRole("button", { name: "Next" })).toBeDisabled()
})
