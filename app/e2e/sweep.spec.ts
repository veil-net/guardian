import { expect, horizontalOverflow, notWhiteOnAccent, test } from "./fixtures"

/**
 * Every route: its heading, its tab title, no sideways scroll, white text on the
 * accent, and no accessibility violations.
 */
const ROUTES = [
  { path: "/login", heading: "Welcome back", title: "Sign in · Guardian" },
  { path: "/dashboard", heading: "Dashboard", title: "Dashboard · Guardian" },
  { path: "/realms", heading: "Realms", title: "Realms · Guardian" },
  { path: "/realms/g", heading: "Guardian realm", title: "Overlay realm · Guardian" },
  { path: "/realms/office", heading: "office", title: "Overlay realm · Guardian" },
  { path: "/realms/field", heading: "field", title: "Overlay realm · Guardian" },
  { path: "/realms/nope", heading: "Overlay realm not found", title: "Overlay realm · Guardian" },
  { path: "/nodes", heading: "Nodes", title: "Nodes · Guardian" },
  { path: "/nodes?filter=expiring", heading: "Nodes", title: "Nodes · Guardian" },
  { path: "/renewals", heading: "Renewals", title: "Renewals · Guardian" },
  { path: "/telemetry", heading: "Telemetry", title: "Telemetry · Guardian" },
  { path: "/inventory", heading: "PQC inventory", title: "PQC inventory · Guardian" },
  { path: "/inventory?tab=services", heading: "PQC inventory", title: "PQC inventory · Guardian" },
  { path: "/inventory?tab=machines", heading: "PQC inventory", title: "PQC inventory · Guardian" },
  { path: "/inventory?realm=lab", heading: "PQC inventory", title: "PQC inventory · Guardian" },
  { path: "/accounts", heading: "Accounts", title: "Accounts · Guardian" },
  { path: "/deployment", heading: "Stack & compliance", title: "Stack & compliance · Guardian" },
  { path: "/settings", heading: "Settings", title: "Settings · Guardian" },
]

test.describe("every route @sweep", () => {
  for (const r of ROUTES) {
    test(r.path, async ({ page, expectAccessible }) => {
      await page.goto(r.path)
      await expect(page.getByRole("heading", { level: 1, name: r.heading, exact: true })).toBeVisible()
      await expect(page).toHaveTitle(r.title)
      expect(await horizontalOverflow(page), "horizontal overflow in px").toBeLessThanOrEqual(0)
      expect(await notWhiteOnAccent(page), "text on the accent that is not white").toEqual([])
      await expectAccessible()
    })
  }
})

test("no page can be framed, sniffed or name itself to the sites it links", async ({ page }) => {
  for (const path of ["/login", "/dashboard", "/api/guardian/guardian"]) {
    const headers = (await page.request.get(path, { maxRedirects: 0 })).headers()
    expect(headers["x-frame-options"], path).toBe("DENY")
    expect(headers["content-security-policy"], path).toBe("frame-ancestors 'none'")
    expect(headers["x-content-type-options"], path).toBe("nosniff")
    expect(headers["referrer-policy"], path).toBe("no-referrer")
    expect(headers["x-powered-by"], path).toBeUndefined()
  }
})

test("the root sends people to sign in", async ({ page }) => {
  await page.goto("/")
  await expect(page).toHaveURL(/\/login$/)
})
