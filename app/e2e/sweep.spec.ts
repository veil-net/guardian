import { asRole, expect, expectRefusal, freshAccount, horizontalOverflow, notWhiteOnAccent, tabsThatScrollVertically, test } from "./fixtures"

/**
 * Every route: its heading, its tab title, no sideways scroll, no row of tabs
 * that scrolls up and down, white text on the accent, and no accessibility
 * violations.
 */
const ROUTES = [
  { path: "/login", heading: "Sign in", title: "Sign in · Guardian" },
  { path: "/overview", heading: "Overview", title: "Overview · Guardian" },
  { path: "/discover", heading: "Discover", title: "Discover · Guardian" },
  { path: "/discover?realm=office", heading: "Discover", title: "Discover · Guardian" },
  { path: "/discover?realm=lab", heading: "Discover", title: "Discover · Guardian" },
  { path: "/discover/inventory", heading: "Inventory", title: "Inventory · Guardian" },
  { path: "/discover/inventory?realm=all", heading: "Inventory", title: "Inventory · Guardian" },
  { path: "/discover/inventory?tab=algorithms", heading: "Inventory", title: "Inventory · Guardian" },
  { path: "/discover/inventory?tab=observers", heading: "Inventory", title: "Inventory · Guardian" },
  { path: "/discover/inventory?realm=lab", heading: "Inventory", title: "Inventory · Guardian" },
  { path: "/discover/observers", heading: "Observers", title: "Observers · Guardian" },
  { path: "/discover/observers?realm=office", heading: "Observers", title: "Observers · Guardian" },
  { path: "/discover/plan", heading: "Migration plan", title: "Migration plan · Guardian" },
  { path: "/discover/plan?realm=office&policy=cnsa", heading: "Migration plan", title: "Migration plan · Guardian" },
  { path: "/discover/endpoints", heading: "TLS endpoints", title: "TLS endpoints · Guardian" },
  { path: "/discover/endpoints?filter=failing", heading: "TLS endpoints", title: "TLS endpoints · Guardian" },
  { path: "/discover/reports", heading: "Reports", title: "Reports · Guardian" },
  { path: "/discover/reports?realm=office", heading: "Reports", title: "Reports · Guardian" },
  { path: "/discover/reports/readiness?realm=office", heading: "Readiness report", title: "Readiness report · Guardian" },
  { path: "/discover/reports/readiness?realm=all&policy=cnsa", heading: "Readiness report", title: "Readiness report · Guardian" },
  { path: "/discover/agent", heading: "PQC Agent", title: "PQC Agent · Guardian" },
  { path: "/network", heading: "Network", title: "Network · Guardian" },
  { path: "/network/nodes", heading: "Nodes", title: "Nodes · Guardian" },
  { path: "/network/nodes?filter=expiring", heading: "Nodes", title: "Nodes · Guardian" },
  { path: "/network/nodes?owner=0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0002&realm=lab", heading: "Nodes", title: "Nodes · Guardian" },
  { path: "/network/realms", heading: "Realms", title: "Realms · Guardian" },
  { path: "/network/realms/g", heading: "Guardian realm", title: "Realm · Guardian" },
  { path: "/network/realms/office", heading: "office", title: "Realm · Guardian" },
  { path: "/network/realms/field", heading: "field", title: "Realm · Guardian" },
  { path: "/network/realms/nope", heading: "Realm not found", title: "Realm · Guardian" },
  { path: "/network/policies", heading: "Network policies", title: "Network policies · Guardian" },
  { path: "/network/jit", heading: "Temporary access", title: "Temporary access · Guardian" },
  { path: "/network/telemetry", heading: "Telemetry", title: "Telemetry · Guardian" },
  { path: "/network/telemetry?realm=office&window=24h&top=50", heading: "Telemetry", title: "Telemetry · Guardian" },
  { path: "/network/access", heading: "Access", title: "Access · Guardian" },
  { path: "/network/access?realm=field", heading: "Access", title: "Access · Guardian" },
  { path: "/network/renewals", heading: "Renewals", title: "Renewals · Guardian" },
  { path: "/defence", heading: "Defence", title: "Defence · Guardian" },
  { path: "/defence/protections", heading: "Protections", title: "Protections · Guardian" },
  { path: "/defence/nodes", heading: "Defence nodes", title: "Defence nodes · Guardian" },
  { path: "/defence/agent", heading: "Intrusion Agent", title: "Intrusion Agent · Guardian" },
  { path: "/defence/agent?tab=runs", heading: "Intrusion Agent", title: "Intrusion Agent · Guardian" },
  { path: "/defence/agent?tab=setup", heading: "Intrusion Agent", title: "Intrusion Agent · Guardian" },
  { path: "/data", heading: "Data", title: "Data · Guardian" },
  { path: "/data/buckets", heading: "Buckets", title: "Buckets · Guardian" },
  { path: "/data/explorer", heading: "S3 browser", title: "S3 browser · Guardian" },
  { path: "/data/policies", heading: "Policies & holds", title: "Policies & holds · Guardian" },
  { path: "/data/audit", heading: "Activity", title: "Activity · Guardian" },
  { path: "/manage", heading: "Manage", title: "Manage · Guardian" },
  { path: "/manage/people", heading: "People", title: "People · Guardian" },
  { path: "/manage/people?filter=pending&role=guardian-user", heading: "People", title: "People · Guardian" },
  { path: "/manage/people/0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0002", heading: "Morgan Hale", title: "Person · Guardian" },
  { path: "/manage/people/0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0001", heading: "Rhea Okafor", title: "Person · Guardian" },
  { path: "/manage/people/0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0003", heading: "Sol Ibarra", title: "Person · Guardian" },
  { path: "/manage/people/nope", heading: "Person not found", title: "Person · Guardian" },
  { path: "/manage/service-accounts", heading: "Service accounts", title: "Service accounts · Guardian" },
  { path: "/manage/certificates", heading: "Certificates", title: "Certificates · Guardian" },
  { path: "/manage/certificates?status=expiring&key=classical", heading: "Certificates", title: "Certificates · Guardian" },
  { path: "/manage/authorities", heading: "Authorities", title: "Authorities · Guardian" },
  { path: "/manage/integrations", heading: "Integrations", title: "Integrations · Guardian" },
  { path: "/manage/activity", heading: "Activity", title: "Activity · Guardian" },
  { path: "/manage/activity?record=certificates", heading: "Activity", title: "Activity · Guardian" },
  { path: "/audit", heading: "Audit", title: "Audit · Guardian" },
  { path: "/audit/tests", heading: "Tests", title: "Tests · Guardian" },
  { path: "/audit/tests?status=failing&framework=soc2", heading: "Tests", title: "Tests · Guardian" },
  { path: "/audit/controls", heading: "Controls", title: "Controls · Guardian" },
  { path: "/audit/controls?framework=nist-800-53&status=failing", heading: "Controls", title: "Controls · Guardian" },
  { path: "/audit/audits/nope", heading: "Audit not found", title: "Audit · Guardian" },
  { path: "/audit/evidence", heading: "Evidence", title: "Evidence · Guardian" },
  { path: "/audit/evidence?from=2026-01-01&to=2026-06-30&realm=office&kind=log", heading: "Evidence", title: "Evidence · Guardian" },
  { path: "/audit/reviews", heading: "Access reviews", title: "Access reviews · Guardian" },
  { path: "/audit/reviews?review=5f1c0a2e-0000-4000-8000-00000000b001", heading: "Access reviews", title: "Access reviews · Guardian" },
  { path: "/audit/audits", heading: "Audits", title: "Audits · Guardian" },
  { path: "/audit/audits/5f1c0a2e-0000-4000-8000-00000000c001", heading: "SOC 2 Type II · FY2026", title: "Audit · Guardian" },
  { path: "/deployment", heading: "Stack & compliance", title: "Stack & compliance · Guardian" },
  { path: "/settings", heading: "Settings", title: "Settings · Guardian" },
]

test.describe("every route @sweep", () => {
  for (const r of ROUTES) {
    test(r.path, async ({ page, expectAccessible }) => {
      // An audit no one may read is not found, as the API answers it.
      if (r.heading === "Audit not found") expectRefusal(page, 404)
      await page.goto(r.path)
      await expect(page.getByRole("heading", { level: 1, name: r.heading, exact: true })).toBeVisible()
      await expect(page).toHaveTitle(r.title)
      expect(await horizontalOverflow(page), "horizontal overflow in px").toBeLessThanOrEqual(0)
      expect(await notWhiteOnAccent(page), "text on the accent that is not white").toEqual([])
      await expectAccessible()
      // Last, once the accessibility check has had the page a while: a row of
      // tabs may come in after the heading. tab-rows.spec.ts waits for each by name.
      expect(await tabsThatScrollVertically(page), "tab lists that scroll up and down").toEqual([])
    })
  }
})

/** "Connect your AI", the full-screen step a new account is shown before the console. */
test("/welcome @sweep", async ({ page, expectAccessible }) => {
  await freshAccount(page)
  await page.goto("/welcome")
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible()
  await expect(page).toHaveTitle("Connect your AI · Guardian")
  expect(await horizontalOverflow(page), "horizontal overflow in px").toBeLessThanOrEqual(0)
  expect(await notWhiteOnAccent(page), "text on the accent that is not white").toEqual([])
  await expectAccessible()
})

/** The outside auditor's console: its audits, and each one; any other address leads to them. */
const OUTSIDE = [
  { path: "/audit/audits", heading: "Audits", title: "Audits · Guardian" },
  { path: "/audit/audits/5f1c0a2e-0000-4000-8000-00000000c001", heading: "SOC 2 Type II · FY2026", title: "Audit · Guardian" },
  { path: "/overview", heading: "Audits", title: "Audits · Guardian" },
]

test.describe("an outside auditor's every route @sweep", () => {
  for (const r of OUTSIDE) {
    test(r.path, async ({ page, expectAccessible }) => {
      await asRole(page, "external-auditor")
      await page.goto(r.path)
      await expect(page.getByRole("heading", { level: 1, name: r.heading, exact: true })).toBeVisible()
      await expect(page).toHaveTitle(r.title)
      expect(await horizontalOverflow(page), "horizontal overflow in px").toBeLessThanOrEqual(0)
      expect(await notWhiteOnAccent(page), "text on the accent that is not white").toEqual([])
      await expectAccessible()
      // Last, once the accessibility check has had the page a while: a row of
      // tabs may come in after the heading. tab-rows.spec.ts waits for each by name.
      expect(await tabsThatScrollVertically(page), "tab lists that scroll up and down").toEqual([])
    })
  }
})

/**
 * Every route as each role below admin: the console asks nothing the role may
 * not read, so the API -- and the fixtures, which refuse as it does -- refuses
 * it nothing.
 */
test.describe("every route asks only what the role may read @desktop", () => {
  for (const role of ["user", "auditor", "manager"] as const) {
    for (const r of ROUTES.filter((x) => x.path !== "/login")) {
      test(`${role} ${r.path}`, async ({ page }) => {
        if (r.heading === "Audit not found") expectRefusal(page, 404)
        const refused: string[] = []
        page.on("response", (res) => {
          if (res.status() === 403) refused.push(`${res.request().method()} ${new URL(res.url()).pathname}`)
        })
        await asRole(page, role)
        await page.goto(r.path)
        await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible()
        await page.waitForLoadState("networkidle")
        expect(refused, `refused ${role}`).toEqual([])
      })
    }
  }
})

test("the fixtures refuse a role below the least its route asks, as the API does", async ({ page, baseURL }) => {
  const origin = { origin: new URL(baseURL!).origin }
  await asRole(page, "user")
  expect((await page.request.get("/api/guardian/realms")).status()).toBe(200)
  for (const path of ["/api/guardian/accounts", "/api/guardian/pki/certificates", "/api/guardian/realms/office/renewals", "/api/guardian/audit/catalogue"]) {
    expect((await page.request.get(path)).status(), path).toBe(403)
  }
  await asRole(page, "auditor")
  expect((await page.request.get("/api/guardian/accounts")).status()).toBe(200)
  expect((await page.request.post("/api/guardian/realms/office/nodes", { headers: origin, data: {} })).status()).toBe(403)
  await asRole(page, "manager")
  expect((await page.request.get("/api/guardian/realms/office/compartments")).status()).toBe(403)
  expect((await page.request.post("/api/guardian/realms", { headers: origin, data: {} })).status()).toBe(403)
  expect((await page.request.post("/api/guardian/audit/audits", { headers: origin, data: {} })).status()).toBe(403)
  // A manager makes authorities now: an empty one is the pipe's to refuse.
  expect((await page.request.post("/api/guardian/pki/authorities", { headers: origin, data: {} })).status()).toBe(400)
})

test("no page can be framed, sniffed or name itself to the sites it links", async ({ page }) => {
  for (const path of ["/login", "/overview", "/api/guardian/guardian"]) {
    const headers = (await page.request.get(path, { maxRedirects: 0 })).headers()
    expect(headers["x-frame-options"], path).toBe("DENY")
    expect(headers["content-security-policy"], path).toBe("frame-ancestors 'none'")
    expect(headers["x-content-type-options"], path).toBe("nosniff")
    expect(headers["referrer-policy"], path).toBe("same-origin")
    expect(headers["x-powered-by"], path).toBeUndefined()
    if (path.startsWith("/api/")) expect(headers["cache-control"], path).toBe("no-store")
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

test("the console's backend refuses a body past the API's 100 KB in bytes, however it is sent", async ({ baseURL }) => {
  const origin = new URL(baseURL!).origin
  const url = `${origin}/api/guardian/audit/reviews`
  const headers = { origin, "content-type": "application/json" }
  // 60,000 two-byte characters: under 100,000 characters, 120,000 bytes.
  const body = new TextEncoder().encode(JSON.stringify({ title: "é".repeat(60_000) }))
  /** The body in 16 KB chunks, naming no length. */
  const chunked = (bytes: Uint8Array) =>
    new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < bytes.length; i += 16_384) c.enqueue(bytes.slice(i, i + 16_384))
        c.close()
      },
    })
  const post = (b: BodyInit) => fetch(url, { method: "POST", headers, body: b, duplex: "half" } as RequestInit & { duplex: "half" })

  expect((await post(body)).status, "with its length").toBe(413)
  expect((await post(chunked(body))).status, "in chunks").toBe(413)
  // One within the limit, in chunks too, is answered.
  expect((await post(chunked(new TextEncoder().encode(JSON.stringify({ title: "Chunked review" }))))).ok).toBe(true)
})

test("the fixture BFF rejects non-object JSON primitives with 400 matching express.json strict mode", async ({ baseURL }) => {
  const origin = new URL(baseURL!).origin
  const url = `${origin}/api/guardian/service-accounts/00000000-0000-4000-8000-000000000000`
  const patch = (raw: string) => fetch(url, { method: "PATCH", headers: { origin, "content-type": "application/json" }, body: raw })
  for (const raw of ["null", "42", "true", "false", '""', '"abc"']) {
    const res = await patch(raw)
    expect(res.status, raw).toBe(400)
    expect(await res.json(), raw).toEqual({ message: "The request body is not JSON." })
  }
  for (const raw of ["{}", ""]) {
    const res = await patch(raw)
    expect(res.status, JSON.stringify(raw)).toBe(400)
    expect((await res.json()).message, JSON.stringify(raw)).toBe("Specify at least one field to update.")
  }
  const arrRes = await patch("[]")
  expect(arrRes.status).toBe(400)
  expect((await arrRes.json()).message).toBe("Validation failed (object is expected)")
})

test("a form the console posts names the console's origin, which signing out requires", async ({ page, baseURL }) => {
  // Every sign-out (the menu, idle, no role) is a form POST, and the route refuses
  // any Origin but the console's own. A page under `Referrer-Policy: no-referrer`
  // makes such a form send `Origin: null`, so each one was refused and the
  // session lived on.
  await page.goto("/overview")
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

test("the root leads to the overview, which sends anyone signed out to sign in", async ({ page }) => {
  const res = await page.request.get("/", { maxRedirects: 0 })
  expect(res.headers()["location"]).toBe("/overview")
  // The fixture console is always signed in; a live one with no session goes on to /login (lib/server/console.ts).
  await page.goto("/")
  await expect(page).toHaveURL(/\/overview$/)
})
