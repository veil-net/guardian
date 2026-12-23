import type { Page } from "@playwright/test"

import { asRole, dialog, expect, guardianAs, isMobile, tableRows, productsOff, rail, tabBar, test } from "./fixtures"

/** The products the console offers: the rail on a wide screen, the tab bar on a phone. */
const products = (page: Page) => (isMobile(page) ? tabBar(page) : rail(page))

/** The page streams behind the console's shell, so not found is what it says, not its status. */
async function notFound(page: Page, path: string) {
  await page.goto(path)
  await expect(page.getByText("This page could not be found."), path).toBeVisible()
}

test("with Protect off, the console shows no Protect, and its addresses answer not found", async ({ page }) => {
  await productsOff(page, "protect")
  await page.goto("/overview")
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible()
  await expect(products(page).getByRole("link", { name: "Protect", exact: true })).toHaveCount(0)
  await expect(products(page).getByRole("link", { name: "Discover", exact: true })).toBeVisible()
  await expect(products(page).getByRole("link", { name: "Audit", exact: true })).toBeVisible()
  // Nothing on the Overview leads into Protect: the fleet's items lead to Discover's observers.
  await expect(page.locator('a[href^="/protect"]')).toHaveCount(0)
  // A machine joins as an observer, from the Overview's one action.
  await page.getByRole("button", { name: "Commission observer" }).click()
  await expect(dialog(page, "Commission observer")).toBeVisible()
  await page.keyboard.press("Escape")

  for (const path of ["/protect", "/protect/nodes", "/protect/realms", "/protect/agent"]) await notFound(page, path)
})

test("with Protect off, the Overview's items say what they are: a realm's delegation leads to its observers, the stack's credential to Settings (U5)", async ({
  page,
}) => {
  // The stack's own credential runs out in its last fortnight (the fixtures' clock is 23 Sep 2026), so the Overview lists it.
  await guardianAs(page, { notAfter: "2026-09-28T12:00:00Z" })
  /** An item's link, by where it leads: its action on a wide screen, the whole row on a phone. */
  const item = (href: string, words: RegExp) => page.locator(`a[href="${href}"]`).filter({ visible: true }).filter({ hasText: words })
  const expiring = page.getByText(/^Guardian realm credential expires in \d+ days?/).filter({ visible: true })

  // With Protect on (control): lab's delegation opens lab in Protect, the credential is listed, and refusals lead to their record.
  await page.goto("/overview")
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible()
  await expect(page.locator('a[href="/protect/realms/lab"]').filter({ visible: true })).toHaveCount(1)
  await expect(expiring).toBeVisible()
  await expect(page.locator('a[href="/protect/renewals?outcome=refused"]').filter({ visible: true })).toHaveCount(1)

  await productsOff(page, "protect")
  await page.goto("/overview")
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible()
  // lab's delegation runs out within 7 days: the item leads to lab's observers, not to every one.
  await expect(page.locator('a[href="/discover/observers?realm=lab"]').filter({ visible: true })).toHaveCount(1)
  await expect(page.locator('a[href^="/protect"]')).toHaveCount(0)
  // The stack's own credential is an admin's, in Settings.
  await expect(expiring).toBeVisible()
  await expect(item("/settings", /^(Open settings$|Guardian realm credential expires)/)).toHaveCount(1)
  // Refusals are read, not opened: their record is Protect's.
  await expect(page.getByText(/refused in the last 24 h$/).filter({ visible: true })).toHaveCount(1)
  await expect(page.getByText("Reasons are in the renewal record.")).toHaveCount(0)
})

test("with Protect off, a new stack's admin makes the genesis node and the first sub-realm outside Protect (U6)", async ({ page }) => {
  await productsOff(page, "protect")
  // A stack with no sub-realm and no genesis node yet.
  await page.route("**/api/guardian/realms", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    const response = await route.fetch()
    const realms = (await response.json()) as { depth: number }[]
    await route.fulfill({ response, json: realms.filter((r) => r.depth === 0) })
  })
  await page.route("**/api/guardian/realms/*/nodes", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    const response = await route.fetch()
    await route.fulfill({ response, json: [] })
  })
  await page.goto("/deployment")
  await page.getByRole("button", { name: "Commission genesis node" }).click()
  // Protect's own dialog, not Discover's observer one, on the guardian realm: a genesis node.
  const form = dialog(page, "Commission node")
  await expect(form).toBeVisible()
  await expect(form.getByRole("radio", { name: /^guardian/ })).toBeChecked()
  await expect(dialog(page, "Commission observer")).toHaveCount(0)
  await page.keyboard.press("Escape")

  await page.goto("/discover/observers")
  await expect(page.getByRole("button", { name: "Commission observer" })).toHaveCount(0)
  await page.getByRole("button", { name: "New sub-realm" }).click()
  await expect(dialog(page, "New sub-realm")).toBeVisible()
})

test("with Protect off, a manager's new user gets an observer (U9)", async ({ page }) => {
  await productsOff(page, "protect")
  await asRole(page, "scoped-manager")
  const bodies: unknown[] = []
  page.on("request", (r) => {
    if (r.method() === "POST" && /\/api\/guardian\/realms\/[^/]+\/nodes$/.test(new URL(r.url()).pathname)) bodies.push(r.postDataJSON())
  })
  await page.goto("/manage/people")
  await page.getByRole("button", { name: "Create user" }).first().click()
  const form = dialog(page, "Create user")
  const next = form.getByRole("button", { name: "Next" })
  await form.getByLabel("Username").fill("o.lee")
  await form.getByLabel("First name").fill("Oda")
  await form.getByLabel("Last name").fill("Lee")
  await next.click()
  await form.getByLabel("Node name").fill("probe-9")
  await next.click()
  await expect(form).toContainText(/Node\s*probe-9, commissioned now as an observer/)
  await form.getByRole("button", { name: "Create user" }).click()
  await expect(dialog(page, "Temporary password for o.lee")).toBeVisible()
  expect(bodies).toEqual([{ name: "probe-9", observer: true, flows: true }])
})

test("an observer's state comes from its flow records, which an observer alone still sends (U10)", async ({ page }) => {
  await productsOff(page, "protect")
  // ws-ops-03 sends no telemetry, but its flow records still come in.
  let records = true
  await page.route("**/api/guardian/realms/office/flow-records/coverage", async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as { nodes: { name: string; state: string; lastRecordAt: string | null }[] }
    for (const n of body.nodes)
      if (n.name === "ws-ops-03")
        Object.assign(n, records ? { state: "observing", lastRecordAt: new Date(Date.now() - 120_000).toISOString() } : { state: "silent" })
    await route.fulfill({ response, json: body })
  })
  await page.goto("/discover/observers?realm=office&filter=silent")
  await expect(page.getByRole("button", { name: /^Open ws-ops-03/ }).filter({ visible: true })).toHaveCount(0)
  await page.goto("/discover/observers?realm=office&filter=observing")
  await expect(page.getByRole("button", { name: /^Open ws-ops-03/ }).filter({ visible: true })).toHaveCount(1)
  // The row says the same, on a phone as on a wide screen (R2F-2).
  const row = isMobile(page)
    ? page.getByRole("list", { name: "Observers" }).getByRole("button").filter({ hasText: "ws-ops-03" })
    : tableRows(page).filter({ hasText: "ws-ops-03" })
  await expect(row).toContainText("Observing")
  await expect(row).not.toContainText(/not reporting/i)
  // Refresh reads the records again (R2F-3).
  records = false
  await page.getByRole("button", { name: "Refresh observers" }).click()
  await expect(page.getByRole("button", { name: /^Open ws-ops-03/ }).filter({ visible: true })).toHaveCount(0)
})

test("with Protect off, the jump list offers observers, not nodes or realms", async ({ page }) => {
  await productsOff(page, "protect")
  await page.goto("/discover")
  await page.getByRole("button", { name: "Search or jump to" }).click()
  const palette = dialog(page, "Search or jump to")
  await palette.getByRole("combobox", { name: "Search or jump to" }).fill("commission")
  await expect(palette.getByRole("option", { name: /Commission observer/ })).toBeVisible()
  await expect(palette.getByRole("option", { name: /Commission node/ })).toHaveCount(0)
  await palette.getByRole("combobox", { name: "Search or jump to" }).fill("ws-ops-03")
  await expect(palette.getByRole("option", { name: /ws-ops-03/ })).toHaveCount(0)
})

test("with Protect off, the agent comes to Discover, and its links follow it", async ({ page }) => {
  await productsOff(page, "protect")
  await page.goto("/discover")
  if (isMobile(page)) {
    await page.getByRole("navigation", { name: "Discover pages", exact: true }).getByRole("link", { name: /^Agent/ }).click()
  } else {
    await page.locator("[data-slot=sidebar-container]").getByRole("navigation", { name: "Discover", exact: true }).getByRole("link", { name: /^Agent/ }).click()
  }
  await expect(page).toHaveURL(/\/discover\/agent/)
  await expect(page.getByRole("heading", { name: "Agent", level: 1 })).toBeVisible()
  await expect(page.locator('a[href^="/protect"]')).toHaveCount(0)
})

test("with Protect on, Discover has no Agent page of its own (a control)", async ({ page }) => {
  await notFound(page, "/discover/agent")
})

test("with Audit off, the console shows no Audit, and its addresses answer not found", async ({ page }) => {
  await productsOff(page, "audit")
  await page.goto("/overview")
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible()
  await expect(products(page).getByRole("link", { name: "Audit", exact: true })).toHaveCount(0)
  await expect(products(page).getByRole("link", { name: "Protect", exact: true })).toBeVisible()
  await expect(page.locator('a[href^="/audit"]')).toHaveCount(0)
  for (const path of ["/audit", "/audit/tests", "/audit/audits"]) await notFound(page, path)
})

test("with Audit off, Manage still keeps its record of activity (U1)", async ({ page }) => {
  await productsOff(page, "audit")
  for (const role of ["admin", "scoped-manager"] as const) {
    await asRole(page, role)
    await page.goto("/manage/activity")
    await expect(page.getByRole("heading", { name: "Activity", level: 1 })).toBeVisible()
    await expect(page.getByText("Auditor or Manager role required")).toHaveCount(0)
    await expect(page.getByLabel("Search activity")).toBeVisible()
  }
})

test("with Protect off, a user has no agent in Discover (U13)", async ({ page }) => {
  await productsOff(page, "protect")
  await asRole(page, "user")
  await page.goto("/discover/agent")
  await expect(page.getByText("Admin or Manager role required")).toBeVisible()
  await expect(page.getByRole("tab", { name: "Setup" })).toHaveCount(0)
})

test("with Protect off, a user's console asks for no agent findings, as it has no Agent page (U8)", async ({ page }) => {
  await productsOff(page, "protect")
  await asRole(page, "user")
  const asked: string[] = []
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/api/guardian/findings/summary") asked.push(r.url())
  })
  await page.goto("/overview")
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible()
  await page.waitForLoadState("networkidle")
  expect(asked).toEqual([])
})

test("with both off, an auditor lands in Discover, and Discover and Manage are all there is", async ({ page }) => {
  await productsOff(page, "protect", "audit")
  await asRole(page, "auditor")
  await page.goto("/overview")
  await expect(page).toHaveURL(/\/discover$/)
  await expect(products(page).getByRole("link", { name: "Discover", exact: true })).toBeVisible()
  await expect(products(page).getByRole("link", { name: "Manage", exact: true })).toBeVisible()
  await expect(products(page).getByRole("link", { name: "Audit", exact: true })).toHaveCount(0)
  await expect(products(page).getByRole("link", { name: "Protect", exact: true })).toHaveCount(0)
})

test("with both off, the API answers as it always does: screens are hidden, nothing is refused (a control)", async ({ page }) => {
  await productsOff(page, "protect", "audit")
  await page.goto("/discover")
  for (const path of ["/api/guardian/realms/office/nodes", "/api/guardian/audit/tests"]) {
    const answer = await page.request.get(path)
    expect(answer.status(), path).toBe(200)
  }
})

test("with Audit off, an outside auditor is told the audits are not open here, not shown a blank (U17)", async ({ page }) => {
  await productsOff(page, "audit")
  await asRole(page, "external-auditor")
  await page.goto("/overview")
  await expect(page.getByRole("heading", { level: 1, name: "Audits are not available" })).toBeVisible()
})

test("with Data off, the console hides Data and its addresses answer not found", async ({ page }) => {
  await productsOff(page, "data")
  await page.goto("/overview")
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible()
  await expect(products(page).getByRole("link", { name: "Data", exact: true })).toHaveCount(0)
  await expect(page.locator('a[href^="/data"]')).toHaveCount(0)
  for (const path of ["/data", "/data/buckets", "/data/audit"]) await notFound(page, path)
})
