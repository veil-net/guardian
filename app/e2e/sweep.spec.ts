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
  { path: "/certificates", heading: "Certificates", title: "Certificates · Guardian" },
  { path: "/certificates?tab=authorities", heading: "Certificates", title: "Certificates · Guardian" },
  { path: "/certificates?tab=endpoints", heading: "Certificates", title: "Certificates · Guardian" },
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
    expect(headers["referrer-policy"], path).toBe("same-origin")
    expect(headers["x-powered-by"], path).toBeUndefined()
  }
})

test("the console's backend answers its own pages only, reads included", async ({ page }) => {
  for (const site of ["same-site", "cross-site"]) {
    const res = await page.request.get("/api/guardian/guardian", { headers: { "sec-fetch-site": site } })
    expect(res.status(), site).toBe(403)
  }
  for (const site of ["same-origin", "none"]) {
    const res = await page.request.get("/api/guardian/guardian", { headers: { "sec-fetch-site": site } })
    expect(res.status(), site).toBe(200)
  }
})

test("a form the console posts names the console's origin, which signing out requires", async ({ page, baseURL }) => {
  // Every sign-out (the menu, idle, no role) is a form POST, and the route refuses
  // any Origin but the console's own. A page under `Referrer-Policy: no-referrer`
  // makes such a form send `Origin: null`, so each one was refused and the
  // session lived on.
  await page.goto("/dashboard")
  let origin: string | undefined
  await page.route("**/api/auth/logout", async (route) => {
    origin = (await route.request().allHeaders())["origin"]
    await route.fulfill({ status: 204 })
  })
  await page.evaluate(() => {
    const form = document.createElement("form")
    form.method = "post"
    form.action = "/api/auth/logout"
    document.body.append(form)
    form.submit()
  })
  await expect.poll(() => origin).toBe(new URL(baseURL!).origin)
})

test("the root sends people to sign in", async ({ page }) => {
  await page.goto("/")
  await expect(page).toHaveURL(/\/login$/)
})
