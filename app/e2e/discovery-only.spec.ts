import type { Page } from "@playwright/test"

import { asRole, capabilitiesAs, dialog, expect, isMobile, rail, tabBar, test } from "./fixtures"

/** All 6 console sections stay visible in the rail (desktop) or tab bar (phone). */
const sections = (page: Page) => (isMobile(page) ? tabBar(page) : rail(page))

test("with Network disabled on credential, all 6 sections remain visible and disabled pages show VeilnetMark", async ({ page }) => {
  await capabilitiesAs(page, { protect: false })
  await page.goto("/overview")
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible()
  const expected = isMobile(page)
    ? ["Discovery", "Defence", "Network", "Data", "Manage", "Audit"]
    : ["Overview", "Discovery", "Defence", "Network", "Data", "Manage", "Audit"]
  for (const name of expected) {
    await expect(sections(page).getByRole("link", { name: new RegExp(`^${name}`) })).toBeVisible()
  }
  await expect(page.locator('a[href^="/protect"]')).toHaveCount(0)

  // Commission CTA on Overview falls back to observer commissioning when Network is disabled.
  await page.getByRole("button", { name: "Commission observer" }).click()
  await expect(dialog(page, "Commission observer")).toBeVisible()
  await page.keyboard.press("Escape")

  // Disabled Network routes render the VeilnetMark disabled surface with zero raw capability bit names.
  for (const path of ["/network", "/network/nodes", "/network/realms"]) {
    await page.goto(path)
    await expect(page.getByRole("heading", { name: "Network is not enabled on this guardian" }), path).toBeVisible()
    await expect(page.getByRole("button", { name: "Acquire new credentials" })).toBeVisible()
    await expect(page.locator("body")).not.toContainText("CAPABILITY_")
  }
})

test("legacy /protect routes redirect to /network and /protect/agent redirects to /defence/agent", async ({ page }) => {
  await page.goto("/protect")
  await expect(page).toHaveURL(/\/network$/)
  await page.goto("/protect/nodes")
  await expect(page).toHaveURL(/\/network\/nodes$/)
  await page.goto("/protect/realms/lab")
  await expect(page).toHaveURL(/\/network\/realms\/lab$/)
  await page.goto("/protect/agent")
  await expect(page).toHaveURL(/\/defence\/agent$/)
})

test("with Network disabled, Overview items route realm delegations to observers and guardian credential to Settings", async ({ page }) => {
  await page.route("**/api/guardian/guardian", async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as { powers?: Record<string, boolean> }
    await route.fulfill({
      response,
      json: {
        ...body,
        notAfter: "2026-09-28T12:00:00Z",
        powers: { ...body.powers, protect: false },
      },
    })
  })
  const expiring = page.getByText(/^Guardian realm credential expires in \d+ days?/).filter({ visible: true })

  await page.goto("/overview")
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible()
  await expect(page.locator('a[href="/discover/observers?realm=lab"]').filter({ visible: true })).toHaveCount(1)
  await expect(page.locator('a[href^="/protect"]')).toHaveCount(0)
  await expect(expiring).toBeVisible()
  await expect(page.locator('a[href="/settings"]').filter({ visible: true }).first()).toBeVisible()
})

test("with Network and Discovery both disabled, Overview omits /discover/observers links on fleet attention items", async ({ page }) => {
  await capabilitiesAs(page, { protect: false, discovery: false })
  await page.goto("/overview")
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible()
  await expect(page.getByText(/realm credential expires in \d+ days?/).filter({ visible: true })).toBeVisible()
  await expect(page.locator('a[href^="/discover/observers"]')).toHaveCount(0)
  await expect(page.locator('a[href^="/network/realms/"]')).toHaveCount(0)
})

test("with Network disabled, a user role gets no /discover/observers link for grouped expiring nodes", async ({ page }) => {
  await asRole(page, "user")
  await capabilitiesAs(page, { protect: false, discovery: true })
  await page.route("**/api/guardian/realms/*/nodes", async (route) => {
    const response = await route.fetch()
    const nodes = (await response.json()) as Record<string, unknown>[]
    if (!route.request().url().includes("/realms/office/nodes") || nodes.length === 0) {
      await route.fulfill({ response, json: nodes })
      return
    }
    const base = nodes[0]!
    const soon = "2026-09-25T12:00:00.000Z"
    const synthetic = Array.from({ length: 4 }, (_, i) => ({
      ...base,
      id: `user-expiring-${i}`,
      name: `user-expiring-${i}`,
      anchorId: `anc${String(i).padStart(52, "a")}`,
      status: "active",
      credentialNotAfter: soon,
      notAfter: soon,
    }))
    await route.fulfill({ response, json: synthetic })
  })
  await page.goto("/overview")
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible()
  await expect(page.getByText(/\d+ nodes with credentials expiring within 7 days/).filter({ visible: true })).toBeVisible()
  await expect(page.locator('a[href^="/discover/observers"]')).toHaveCount(0)
  await expect(page.locator('a[href^="/network/nodes"]')).toHaveCount(0)
})
