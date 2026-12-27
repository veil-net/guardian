import { readFile } from "node:fs/promises"

import { API_URL, envFile } from "./env"
import { expect, openPage, rail, RUN, shot, sidebar, signIn, sweep, test } from "./live"

test.describe.configure({ mode: "serial" })

// The stack's database outlives the run: whatever a failed run left active is
// revoked and archived here, so the next one starts from a clean tree.
test.afterAll(async ({ browser }, testInfo) => {
  const page = await browser.newPage({ baseURL: testInfo.project.use.baseURL, ignoreHTTPSErrors: true })
  await signIn(page, "admin")
  await sweep(page)
  await page.close()
})

/**
 * An administrator's day against the real stack: the realm credential this
 * guardian holds, a sub-realm minted and archived, a node commissioned, its
 * manifest taken, and the node revoked.
 */
test("an administrator runs the overlay realm tree end to end", async ({ page }) => {
  const realmName = `e2e-${RUN}`
  const cidr = `10.${100 + (Number.parseInt(RUN.slice(-3), 36) % 150)}.0.0/24`
  const nodeName = `node-${RUN}`

  await signIn(page, "admin")
  // Whatever this deployment holds, read from it rather than assumed.
  const held = (await (await page.request.get("/api/guardian/guardian")).json()) as {
    guardianName: string
    pathLen: number
  }
  const realms = (await (await page.request.get("/api/guardian/realms")).json()) as {
    parentRealmId: string | null
    cidr: string
  }[]
  expect(held.pathLen, "a credential with pathLen 0 can mint no sub-realm, which this journey does").toBeGreaterThan(0)
  await expect(page.getByText(held.guardianName).first()).toBeVisible()
  // The realm credential is Network's: the overlay and what it rests on.
  await openPage(page, "Network")
  await expect(page.getByText(`pathLen ${held.pathLen}`)).toBeVisible()
  await shot(page, "01-dashboard")

  await openPage(page, "Network", "Realms")
  await expect(page.getByRole("heading", { level: 1, name: "Realms" })).toBeVisible()
  const guardianCidr = realms.find((r) => r.parentRealmId === null)!.cidr
  await expect(page.locator("main").getByText(guardianCidr).first()).toBeVisible()
  await shot(page, "02-realms")

  // Create a sub-realm: one signature against the pinned genesis, by the API's anchord.
  await page.getByRole("button", { name: "New sub-realm" }).click()
  const mint = page.getByRole("dialog", { name: "New sub-realm" })
  await mint.getByLabel("Name", { exact: true }).fill(realmName)
  await mint.getByLabel("Description").fill("Minted by the live e2e suite.")
  await mint.getByRole("button", { name: "Next" }).click()
  await mint.getByLabel("Address range", { exact: true }).fill(cidr)
  await mint.getByRole("button", { name: "Next" }).click()
  await mint.getByRole("button", { name: "Create sub-realm" }).click()
  await page.waitForURL(/\/network\/realms\/[0-9a-f-]{36}$/)
  await expect(page.getByRole("heading", { level: 1, name: realmName })).toBeVisible()
  await expect(page.getByText("No nodes commissioned")).toBeVisible()
  await shot(page, "03-sub-realm")

  // Commission a member node into it and take the manifest, shown once. The header's: the empty Nodes panel offers it too.
  await page.getByRole("button", { name: "Commission node" }).first().click()
  // In steps, from the realm it was opened in: identity, options, then the review that signs it.
  const form = page.getByRole("dialog", { name: "Commission node" })
  await form.getByRole("button", { name: "Next" }).click()
  await form.getByLabel("Name", { exact: true }).fill(nodeName)
  await form.getByRole("button", { name: "Next" }).click()
  await form.getByLabel(/Description/).fill("Commissioned by the live e2e suite.")
  await form.getByRole("button", { name: "Next" }).click()
  await form.getByRole("button", { name: "Commission and sign" }).click()
  const manifest = page.getByRole("dialog", { name: `${nodeName} commissioned` })
  await expect(manifest).toContainText("Shown once.")
  await shot(page, "04-manifest")

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    manifest.getByRole("button", { name: `Download ${nodeName}.b64` }).click(),
  ])
  const doc = JSON.parse(Buffer.from((await readFile((await download.path())!, "utf8")).trim(), "base64").toString())
  // Only the public parts are asserted; identity and renewalSecret stay unread.
  expect(doc).toMatchObject({ formatVersion: 1, kind: "anchor", renewalAuth: "node-secret", taints: [realmName] })
  expect(doc.realm).toMatch(/^realm/)
  const address = doc.ipv4.split("/")[0]
  expect(doc.ipv4).toBe(`${address}/24`)
  expect(address.startsWith(cidr.split(".").slice(0, 3).join("."))).toBe(true)
  // Nodes renew against the API's own address, not the console's.
  expect(doc.renewalUrl).toMatch(new RegExp(`^${API_URL.replace(/[.]/g, "\\.")}/nodes/[0-9a-f-]{36}/credential$`))
  await manifest.getByRole("button", { name: "Done" }).click()

  // It is listed with a fresh credential and an address from the range: the
  // node window, or the sub-realm's delegation if that is shorter. Days left
  // floor, so a 30-day credential signed seconds ago reads 29. Its meter's
  // figure is in days, "29 d".
  const days = Math.min(
    Number(envFile("GUARDIAN_NODE_CREDENTIAL_DAYS", "90")),
    Number(envFile("GUARDIAN_DELEGATION_DAYS", "180"))
  )
  const row = page.locator("table tbody tr").filter({ hasText: nodeName })
  await expect(row.getByRole("cell").filter({ hasText: new RegExp(`^(${days - 1}|${days}) d$`) })).toHaveCount(1)
  await expect(row.getByRole("cell", { name: address, exact: true })).toHaveCount(1)
  await row.click()
  const sheet = page.locator("[data-slot=sheet-content]").filter({ has: page.getByRole("heading", { name: nodeName }) })
  await expect(sheet).toContainText("Sealed · set at commissioning")
  await expect(sheet).toContainText(/Never reported|Not reporting/)
  await sheet.getByRole("tab", { name: "Renewals" }).click()
  await expect(sheet).toContainText("No renewals yet.")
  await shot(page, "05-node-sheet")

  // Revoke it: the API refuses its next renewal.
  await sheet.getByRole("button", { name: "Revoke" }).click()
  const revoke = page.getByRole("dialog", { name: `Revoke ${nodeName}?` })
  await revoke.getByLabel(/to confirm/).fill(nodeName)
  await shot(page, "06-revoke")
  await revoke.getByRole("button", { name: "Revoke node" }).click()
  await expect(sheet.getByText("Revoked", { exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(row).toContainText("Revoked")
  await shot(page, "07-revoked")

  // The same node on the fleet-wide list, and in the renewal record's empty state.
  await openPage(page, "Network", "Nodes")
  await page.getByRole("searchbox", { name: "Search nodes" }).fill(nodeName)
  await expect(page.locator("table tbody tr")).toContainText("Revoked")
  await shot(page, "08-nodes")

  await openPage(page, "Network", "Renewals")
  await expect(page.getByRole("heading", { level: 1, name: "Renewals" })).toBeVisible()
  await shot(page, "09-renewals")

  await openPage(page, "Network", "Telemetry")
  await expect(page.getByRole("heading", { level: 1, name: "Telemetry" })).toBeVisible()
  await shot(page, "10-telemetry")

  // Their own page in Manage, from the account menu: the node they commissioned and revoked is on its record.
  await sidebar(page).getByRole("button", { name: /test-admin/ }).click()
  await page.getByRole("menuitem", { name: "Your profile" }).click()
  const activity = page.getByRole("region", { name: "Activity", exact: true })
  await expect(activity).toContainText(`Commissioned ${nodeName}`)
  await expect(activity).toContainText(`Revoked ${nodeName}`)
  await shot(page, "10-your-page")

  // Archive the sub-realm; its record stays, listed as archived.
  await page.goto("/network/realms")
  await page.locator("main").getByRole("link", { name: new RegExp(`^${realmName}`) }).click()
  await page.getByRole("button", { name: "Archive realm" }).click()
  await page.getByRole("dialog", { name: `Archive ${realmName}?` }).getByRole("button", { name: "Archive realm" }).click()
  await page.waitForURL(/\/network\/realms$/)
  await expect(page.getByText(realmName).first()).toBeVisible()
  await shot(page, "11-archived")

  await page.getByRole("link", { name: "Settings", exact: true }).first().click()
  await expect(page.getByText("Local Guardian").first()).toBeVisible()
  await shot(page, "12-settings")

  // Signing out ends the Keycloak session too: the console asks to sign in again.
  await sidebar(page).getByRole("button", { name: /test-admin/ }).click()
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  await page.waitForURL(/\/login$/)
  await page.goto("/overview")
  await page.waitForURL(/\/login$/)
  await shot(page, "13-signed-out")
})

test("an auditor reads auditing, discovery and management records and acts on nothing", async ({ page }) => {
  await signIn(page, "auditor")
  // Auditor reaches Network only for Policies and Temporary access (no fleet or renewals pages).
  await expect(rail(page).getByRole("link", { name: /^Network( \(not enabled\))?$/ })).toHaveAttribute("href", "/network/policies")
  await expect(rail(page).getByRole("link", { name: "Overview" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Commission node" })).toHaveCount(0)
  // Manage: its overview and the record, read; nobody made or changed from here.
  await openPage(page, "Manage")
  await expect(page.getByRole("heading", { level: 1, name: "Manage", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Create account" })).toHaveCount(0)
  await openPage(page, "Manage", "Activity")
  await expect(page.getByRole("link", { name: "Accounts CSV" })).toBeVisible()
  // Certificates: read, never issued from here.
  await openPage(page, "Manage", "Certificates")
  await expect(page.getByRole("heading", { level: 1, name: "Certificates" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Issue certificate" })).toHaveCount(0)
  await shot(page, "14-auditor")
  // Discover: every realm's inventory summed, and the TLS endpoints, watched by a manager only.
  await openPage(page, "Discovery")
  await expect(page.getByRole("heading", { level: 1, name: "Discover", exact: true })).toBeVisible()
  await expect(page.getByRole("link", { name: "Export CBOM" })).toHaveAttribute("href", /^\/api\/guardian\/(realms\/[^/]+\/)?inventory\/cbom\?/)
  await openPage(page, "Discovery", "TLS endpoints")
  await expect(page.getByRole("heading", { level: 1, name: "TLS endpoints" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Watch endpoint" })).toHaveCount(0)
  await shot(page, "14-auditor-discover")
  // Audit: its overview, a pack an auditor may build, tests an admin runs, reviews an admin starts.
  await openPage(page, "Audit")
  await expect(page.getByRole("heading", { level: 1, name: "Audit", exact: true })).toBeVisible()
  await expect(page.getByText("Guardian supplies evidence; it does not certify compliance.")).toBeVisible()
  await expect(page.getByRole("button", { name: "Build evidence pack" })).toBeVisible()
  await openPage(page, "Audit", "Tests")
  await expect(page.getByRole("heading", { level: 1, name: "Tests" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Run tests" })).toHaveCount(0)
  await openPage(page, "Audit", "Reviews")
  await expect(page.getByRole("heading", { level: 1, name: "Access reviews" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Start access review" })).toHaveCount(0)
  await shot(page, "14-auditor-audit")
})

test("a user sees only their owned nodes and is refused audit, discovery, management and renewals", async ({ page }) => {
  await signIn(page, "user")
  await expect(rail(page).getByRole("link", { name: "Discovery" })).toHaveCount(0)
  await expect(rail(page).getByRole("link", { name: "Manage" })).toHaveCount(0)
  await expect(rail(page).getByRole("link", { name: "Audit" })).toHaveCount(0)
  await page.goto("/network/renewals")
  await expect(page.getByText("Manager role required")).toBeVisible()
  await page.goto("/manage/certificates")
  await expect(page.getByText("Auditor or Manager role required")).toBeVisible()
  await page.goto("/manage")
  await expect(page.getByText("Auditor or Manager role required")).toBeVisible()
  await page.goto("/discover")
  await expect(page.getByText("Auditor or Manager role required")).toBeVisible()
  await page.goto("/audit")
  await expect(page.getByText("Auditor role required")).toBeVisible()
  await shot(page, "15-user")
})

test("caddy routes only what it should", async ({ request, baseURL }) => {
  const node = "00000000-0000-4000-8000-000000000000"
  // The renewal route reaches the API, which refuses a bearer it never issued.
  const renew = await request.post(`/nodes/${node}/credential`, {
    headers: { Authorization: `Bearer ${node}.not-a-secret` },
    data: { anchorId: "anchor1none" },
  })
  expect(renew.status()).not.toBe(404)
  expect((await renew.json()).statusCode).toBe(renew.status())
  // Nothing else of the API is on the network: not the same path by GET, and not
  // an operator route -- these fall through to the console, which has no such page.
  for (const path of [`/nodes/${node}/credential`, "/guardian", "/health/ready"]) {
    const res = await request.get(path)
    expect(res.status(), path).toBe(404)
    expect(res.headers()["content-type"], path).toContain("text/html")
  }
  // The authorities' distribution point: four reads, and nothing else under /ca.
  // An authority this stack never made is the API's 404, in JSON; a write there
  // never reaches the API.
  const crl = await request.get("/ca/no-such-authority/ca.crl")
  expect(crl.status()).toBe(404)
  expect(crl.headers()["content-type"]).toContain("application/json")
  expect((await request.post("/ca/no-such-authority/ca.crl")).status()).not.toBe(200)
  // Keycloak is at /auth on the same address, and says so in its issuer.
  const discovery = await (await request.get("/auth/realms/guardian/.well-known/openid-configuration")).json()
  expect(discovery.issuer).toBe(`${baseURL}/auth/realms/guardian`)
})

test("the BFF refuses what it should", async ({ request, page }) => {
  // No session: the API is not reachable through the proxy at all.
  expect((await request.get("/api/guardian/realms")).status()).toBe(401)
  // Only operator routes are forwarded.
  expect((await request.get("/api/guardian/nodes/x/credential")).status()).toBe(404)

  await signIn(page, "admin")
  // A write from another origin is refused even with the session cookie.
  const res = await page.request.post("/api/guardian/realms", {
    headers: { Origin: "https://evil.example" },
    data: { name: "never", cidr: "10.250.0.0/24" },
  })
  expect(res.status()).toBe(403)
})
