import { asRole, capabilitiesAs, chooseRealm, dialog, expect, expectRefusal, isMobile, rail, tabBar, test } from "./fixtures"

const products = (page: import("@playwright/test").Page) => (isMobile(page) ? tabBar(page) : rail(page))

test("data overview shows storage nodes, zones, active freezes, and scrub CLI", async ({ page }) => {
  await page.goto("/data")
  await expect(page.getByRole("heading", { level: 1, name: "Data", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: /^Open ws-ops-01\b/ })).toBeVisible()
  await expect(page.getByRole("button", { name: /^Open ws-ops-02\b/ })).toBeVisible()
  await expect(page.getByRole("button", { name: /^Open rugged-01\b/ })).toBeVisible()
  const freezesList = isMobile(page) ? page.getByRole("list", { name: "Active holds and freezes" }) : page.locator("[data-slot=card]").filter({ hasText: "Active holds and freezes" }).locator("table")
  await expect(freezesList.getByText("Quarterly compliance hold")).toBeVisible()
  await expect(freezesList.getByText("Indefinite hold")).toBeVisible()

  await page.getByRole("button", { name: /^Open ws-ops-01\b/ }).click()
  const sheet = page.locator("[data-slot=sheet-content]")
  await expect(sheet).toBeVisible()
  await expect(sheet).toContainText("sudo conflux datanode scrub")
})

test("buckets CRUD, IdP-free ACL editor, and access simulator", async ({ page }) => {
  await page.goto("/data/buckets?realm=office")
  await expect(page.getByRole("heading", { level: 1, name: "Buckets", exact: true })).toBeVisible()

  // Register bucket with validation error first, then valid name.
  await page.getByRole("button", { name: "Register bucket" }).click()
  const reg = dialog(page, "Register bucket")
  await reg.getByLabel("Bucket name").fill("BAD_NAME")
  await reg.getByRole("button", { name: "Register bucket" }).click()
  await expect(reg.getByRole("alert")).toContainText("lowercase")
  await reg.getByLabel("Bucket name").fill("mission-archive")
  await reg.getByLabel("Description").fill("Mission artifacts")
  await reg.getByRole("button", { name: "Register bucket" }).click()

  const sheet = page.locator("[data-slot=sheet-content]")
  await expect(sheet).toContainText("mission-archive")
  await expect(sheet).toContainText("sudo conflux data rotate-key -bucket mission-archive -reencrypt")

  // Access rules tab must remain IdP-free in PR 4.
  await sheet.getByRole("tab", { name: "Access rules" }).click()
  await sheet.getByRole("button", { name: "Add rule" }).click()
  const subjectSelect = sheet.getByLabel("Rule 1 subject")
  const options = await subjectSelect.locator("option").allTextContents()
  expect(options).toEqual(["Any node", "Node ID", "Realm", "Compartment (taint)"])
  await subjectSelect.selectOption("any")
  await sheet.getByRole("button", { name: "Publish ACL policy" }).click()
  await expect(sheet.getByRole("button", { name: "Save ACL policy" })).toBeVisible()

  // Close sheet and run simulator.
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "Test bucket access" }).click()
  const sim = dialog(page, "Test bucket access")
  await sim.getByLabel("Bucket").selectOption("classified-intel")
  await sim.getByLabel("Object key (optional)").fill("canary/probe.txt")
  await sim.getByRole("button", { name: "Run simulation" }).click()
  await expect(sim).toContainText("Canary triggered")
})

test("whole-bucket WORM hold requires typed bucket name and enforces decoy admin RBAC", async ({ page }) => {
  await page.goto("/data/buckets?realm=office")
  await page.getByRole("button", { name: /^Open field-telemetry\b/ }).click()
  const sheet = page.locator("[data-slot=sheet-content]")
  await sheet.getByRole("button", { name: "Lock or freeze" }).click()

  const lock = dialog(page, "Lock or freeze field-telemetry")
  await lock.getByLabel("Reason").fill("Legal preservation")
  await lock.getByLabel("Type field-telemetry to confirm").fill("wrong-name")
  await lock.getByRole("button", { name: "Apply WORM hold" }).click()
  await expect(lock.getByRole("alert")).toContainText('Type "field-telemetry"')
  await lock.getByLabel("Type field-telemetry to confirm").fill("field-telemetry")
  await lock.getByRole("button", { name: "Apply WORM hold" }).click()

  await sheet.getByRole("tab", { name: /Locks & freezes/ }).click()
  await expect(sheet).toContainText("Legal preservation")
  await expect(sheet).toContainText("Indefinite hold")
  await sheet.getByRole("button", { name: "Lift" }).click()
  await dialog(page, "Lift freeze on field-telemetry?").getByRole("button", { name: "Lift freeze" }).click()
  await expect(sheet).toContainText("No active holds or freezes")

  // Admin sees the decoy-redirect warning sentence when lifting a decoy freeze in Buckets too.
  await page.goto("/data/buckets?realm=office")
  await page.getByRole("button", { name: /^Open classified-intel\b/ }).click()
  const adminSheet = page.locator("[data-slot=sheet-content]")
  await adminSheet.getByRole("tab", { name: /Locks & freezes/ }).click()
  await adminSheet.getByRole("button", { name: "Lift" }).click()
  const decoyDialog = dialog(page, "Lift freeze on classified-intel?")
  await expect(decoyDialog).toContainText("and stops redirecting reads to decoy-trap")
  await decoyDialog.getByRole("button", { name: "Cancel" }).click()

  // Manager cannot see decoy redirect option or lift a decoy freeze.
  await asRole(page, "manager")
  await page.goto("/data")
  const mgrFreezes = isMobile(page) ? page.getByRole("list", { name: "Active holds and freezes" }) : page.locator("[data-slot=card]").filter({ hasText: "Active holds and freezes" }).locator("table")
  await expect(mgrFreezes.getByText("Admin only")).toBeVisible()
  await page.goto("/data/buckets?realm=office")
  await page.getByRole("button", { name: /^Open classified-intel\b/ }).click()
  await page.locator("[data-slot=sheet-content]").getByRole("button", { name: "Lock or freeze" }).click()
  const mgrLock = dialog(page, "Lock or freeze classified-intel")
  await mgrLock.getByRole("tab", { name: "Suspect caller" }).click()
  await expect(mgrLock.getByLabel(/Decoy redirect bucket/)).toHaveCount(0)
})

test("auditor sees read-only views with redacted taints", async ({ page }) => {
  await asRole(page, "auditor")
  await page.goto("/data/buckets?realm=office")
  await expect(page.getByRole("button", { name: "Register bucket" })).toHaveCount(0)
  await page.getByRole("button", { name: /^Open classified-intel\b/ }).click()
  const sheet = page.locator("[data-slot=sheet-content]")
  await sheet.getByRole("tab", { name: "Access rules" }).click()
  await expect(sheet).toContainText("Compartment (taint) selectors are redacted")
  await expect(sheet.getByRole("button", { name: "Save ACL policy" })).toHaveCount(0)
})

test("activity log filters operations and scopes guardian-user to owned nodes", async ({ page }) => {
  await page.goto("/data/audit")
  await expect(page.getByRole("heading", { level: 1, name: "Activity", exact: true })).toBeVisible()
  await page.getByLabel("Filter by operation").selectOption("CANARY_HIT")
  const log = isMobile(page) ? page.getByRole("list", { name: "Data activity" }) : page.locator("table")
  await expect(log.getByText("canary/keys-export-2026.tar")).toBeVisible()
  await log.getByText("canary/keys-export-2026.tar").click()
  await expect(page.locator("[data-slot=sheet-content]")).toContainText("ML-KEM-1024/ML-DSA-87")
  await page.keyboard.press("Escape")

  // User lands on /data/audit and does not see m.hale's bench-1 or gateway-2 ops.
  await asRole(page, "user")
  await page.goto("/data")
  await expect(page).toHaveURL(/\/data\/audit$/)
  await expect(page.getByText("Data operations involving nodes you own.")).toBeVisible()
  await expect(page.getByText("lab-scratch")).toHaveCount(0)
  await expect(page.getByText("field-telemetry")).toHaveCount(0)
})

test("missing data capability shows disabled section page while keeping Data visible", async ({ page }) => {
  await capabilitiesAs(page, { data: false, dataNode: false })
  await page.goto("/overview")
  await expect(products(page).getByRole("link", { name: /^Data\b/ })).toBeVisible()
  await page.goto("/data")
  await expect(page.getByRole("heading", { name: "Data is not enabled on this guardian" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Acquire new credentials" })).toBeVisible()
  await expect(page.locator("body")).not.toContainText("CAPABILITY_")
})

test("data audit bucket filter submits on Enter, Refresh fires one request, and DataOverview freezes reset page on realm change", async ({ page }) => {
  await page.goto("/data/audit")
  await expect(page.getByRole("heading", { level: 1, name: "Activity", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Refresh", exact: true })).toHaveCount(0)

  const bucketInput = page.getByRole("searchbox", { name: "Filter by bucket" })
  await expect(bucketInput).toHaveAttribute("placeholder", "Exact bucket (Enter)")
  let bucketRequests = 0
  const onBucket = (r: import("@playwright/test").Request) => {
    if (new URL(r.url()).pathname === "/api/guardian/data/audit" && new URL(r.url()).searchParams.has("bucket")) {
      bucketRequests++
    }
  }
  page.on("request", onBucket)
  await bucketInput.fill("classified-intel")
  await page.waitForTimeout(200)
  expect(bucketRequests).toBe(0)
  const submitted = page.waitForRequest(
    (r) => new URL(r.url()).pathname === "/api/guardian/data/audit" && new URL(r.url()).searchParams.get("bucket") === "classified-intel"
  )
  await bucketInput.press("Enter")
  await submitted
  expect(bucketRequests).toBe(1)
  page.off("request", onBucket)

  // Refresh fires exactly one audit request.
  let refreshRequests = 0
  const onRefresh = (r: import("@playwright/test").Request) => {
    if (new URL(r.url()).pathname === "/api/guardian/data/audit") refreshRequests++
  }
  page.on("request", onRefresh)
  const refreshed = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/guardian/data/audit")
  await page.getByRole("button", { name: "Refresh data activity" }).click()
  await refreshed
  await page.waitForTimeout(150)
  expect(refreshRequests).toBe(1)
  page.off("request", onRefresh)

  // Load older -> Refresh data activity sends exactly one page-1 request (no cursor).
  await page.route(/\/api\/guardian\/data\/audit(\?.*)?$/, (route) => {
    const url = new URL(route.request().url())
    const isPage2 = url.searchParams.get("cursor") === "cursor-page-2"
    return route.fulfill({
      json: {
        items: [
          {
            id: isPage2 ? "5f1c0a2e-0000-4000-8000-0000000de902" : "5f1c0a2e-0000-4000-8000-0000000de901",
            realmId: "office",
            nodeId: "n-gateway-1",
            bucket: "classified-intel",
            objectId: isPage2 ? "page-2-obj.bin" : "page-1-obj.bin",
            op: "GET",
            outcome: "ok",
            callerAnchorId: null,
            manifestVersion: 1,
            shardIndex: 0,
            bytes: 128,
            latencyMs: 2.5,
            ruleId: null,
            grantId: null,
            pqcSuite: "ML-KEM-1024/ML-DSA-87",
            observedAt: isPage2 ? "2026-09-22T00:00:00.000Z" : "2026-09-23T00:00:00.000Z",
          },
        ],
        nextCursor: isPage2 ? null : "cursor-page-2",
      },
    })
  })
  await page.goto("/data/audit")
  const auditList = isMobile(page) ? page.getByRole("list", { name: "Data activity" }) : page.locator("table")
  await expect(auditList.getByText("page-1-obj.bin")).toBeVisible()
  const page2Resp = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/guardian/data/audit" && new URL(r.url()).searchParams.get("cursor") === "cursor-page-2"
  )
  await page.getByRole("button", { name: "Load older" }).click()
  await page2Resp
  await expect(auditList.getByText("page-2-obj.bin")).toBeVisible()
  const postCursorReqs: URL[] = []
  const onPostCursor = (r: import("@playwright/test").Request) => {
    const u = new URL(r.url())
    if (u.pathname === "/api/guardian/data/audit") postCursorReqs.push(u)
  }
  page.on("request", onPostCursor)
  const postRefreshResp = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/guardian/data/audit" && !new URL(r.url()).searchParams.has("cursor")
  )
  await page.getByRole("button", { name: "Refresh data activity" }).click()
  await postRefreshResp
  await expect(auditList.getByText("page-1-obj.bin")).toBeVisible()
  await expect(auditList.getByText("page-2-obj.bin")).toHaveCount(0)
  await page.waitForTimeout(150)
  expect(postCursorReqs).toHaveLength(1)
  expect(postCursorReqs[0]!.searchParams.has("cursor")).toBe(false)
  page.off("request", onPostCursor)

  // ActiveFreezesPanel resets page when realm scope changes in-page (both realms have >= 12 items).
  await page.route("**/api/guardian/realms/*/data/freezes", (route) => {
    const isOffice = route.request().url().includes("/office/")
    const items = Array.from({ length: 12 }, (_, i) => ({
      id: `frz-${isOffice ? "office" : "field"}-${i}`,
      realmId: isOffice ? "office" : "field",
      bucket: `b-${i}`,
      suspect: null,
      decoyBucket: null,
      reason: `Hold ${isOffice ? "office" : "field"} ${i}`,
      notAfter: null,
      createdAt: "2026-09-23T00:00:00.000Z",
    }))
    return route.fulfill({ json: items })
  })
  await page.goto("/data?realm=office")
  const freezesCard = page.locator("[data-slot=card]").filter({ hasText: "Active holds and freezes" })
  const freezesList = isMobile(page) ? freezesCard.getByRole("list", { name: "Active holds and freezes" }) : freezesCard.locator("table")
  await expect(freezesList.getByText("Hold office 0")).toBeVisible()
  await freezesCard.getByRole("button", { name: "Next page" }).click()
  await expect(freezesList.getByText("Hold office 10")).toBeVisible()
  await chooseRealm(page, "field")
  await expect(freezesList.getByText("Hold field 0")).toBeVisible()
  await expect(freezesList.getByText("Hold field 10")).toHaveCount(0)
})

test("bucket edit failure announces error with role=alert", async ({ page }) => {
  expectRefusal(page, 400)
  await page.route(/\/api\/guardian\/realms\/office\/data\/buckets\/[^/]+$/, async (route) => {
    if (route.request().method() !== "PUT") {
      await route.continue()
      return
    }
    await route.fulfill({ status: 400, json: { statusCode: 400, message: "Bucket update refused" } })
  })
  await page.goto("/data/buckets?realm=office")
  await page.getByRole("button", { name: /^Open classified-intel\b/ }).click()
  const sheet = page.locator("[data-slot=sheet-content]")
  await sheet.getByRole("button", { name: "Edit details" }).click()
  await sheet.getByRole("button", { name: "Save" }).click()
  await expect(sheet.getByRole("alert")).toContainText("Bucket update refused")
})
