import { FIXTURE_NOW } from "@/lib/guardian/format"
import { capabilitiesAs, dialog, expect, expectRefusal, isMobile, openPage, test } from "./fixtures"

test.describe("capabilities, Defence, split MCP agents, and self-sufficient dialogs", () => {
  test("Overview displays quotas, all 6 sections, and refreshes credentials", async ({ page }) => {
    await page.goto("/overview")
    await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible()
    await expect(page.getByText("Guardian credential & quota")).toBeVisible()
    await expect(page.getByText("Nodes quota")).toBeVisible()
    await expect(page.getByText("Sub-realms quota")).toBeVisible()
    await expect(page.locator("body")).not.toContainText("CAPABILITY_")

    for (const section of ["Discovery", "Defence", "Network", "Data", "Manage", "Audit"]) {
      await expect(page.getByRole("region", { name: "Posture" }).getByText(section, { exact: true }).first()).toBeVisible()
    }

    const renew = page.waitForResponse((r) => r.url().endsWith("/api/guardian/guardian/renew") && r.request().method() === "POST")
    await page.getByRole("button", { name: "Refresh credentials" }).click()
    expect((await renew).ok()).toBe(true)
  })

  test("Defence overview, nodes sheet, protections mutations, and commissioning work without raw capability names", async ({ page }) => {
    await page.goto("/defence")
    await expect(page.getByRole("heading", { level: 1, name: "Defence" })).toBeVisible()
    await expect(page.locator("body")).not.toContainText("CAPABILITY_")
    await expect(page.locator("body")).not.toContainText("catchs")

    await page.getByRole("button", { name: "Commission defence node" }).click()
    await expect(dialog(page, "Commission defence node")).toBeVisible()
    await page.keyboard.press("Escape")

    // Clicking a Recent catches row opens CatchDetailSheet with structured attacker activity table and node transition.
    const catchesBox = isMobile(page)
      ? page.getByRole("list", { name: "Recent catches" })
      : page.locator("table").first()
    await catchesBox.getByRole("button", { name: /SMB NTLM negotiate probe hit decoy canary/ }).click()
    const catchSheet = page.locator("[data-slot=sheet-content]")
    await expect(catchSheet).toBeVisible()
    await expect(catchSheet.getByRole("heading", { name: "Attacker activity" })).toBeVisible()
    const detailTable = catchSheet.locator("table")
    await expect(detailTable).toBeVisible()
    await expect(detailTable).toContainText("What they tried to do")
    await expect(detailTable).toContainText("SMB tree connect")
    await expect(detailTable).toContainText("What they sent")
    await expect(detailTable.getByRole("button", { name: "Copy attacker payload" })).toBeVisible()
    await catchSheet.getByRole("button", { name: "Open node details" }).click()
    const nodeFromCatch = page.locator("[data-slot=sheet-content]")
    await expect(nodeFromCatch.getByRole("tab", { name: "Defence" })).toHaveAttribute("aria-selected", "true")
    await page.keyboard.press("Escape")

    // Clicking a catch without probeDetail/payloadSample renders clean fallback copy.
    await catchesBox.getByRole("button", { name: /Automated banner grabber stalled/ }).click()
    const fallbackSheet = page.locator("[data-slot=sheet-content]")
    await expect(fallbackSheet.locator("table")).toContainText("No probe detail captured")
    await expect(fallbackSheet.locator("table")).toContainText("No payload captured")
    await page.keyboard.press("Escape")

    // Clicking a node in the Defence overview "Defence nodes" card opens the full NodeSheet on its Defence tab.
    await page.getByRole("list", { name: "Defence nodes" }).getByRole("button", { name: /gateway-1/ }).first().click()
    const overviewSheet = page.locator("[data-slot=sheet-content]")
    await expect(overviewSheet).toBeVisible()
    await expect(overviewSheet.getByRole("tab", { name: "Defence" })).toHaveAttribute("aria-selected", "true")
    for (const tabName of ["Overview", "Defence", "Telemetry", "Flows", "Access", "Renewals"]) {
      await expect(overviewSheet.getByRole("tab", { name: new RegExp(`^${tabName}`) })).toBeVisible()
    }
    await expect(overviewSheet.getByText("Active protections")).toBeVisible()
    await expect(overviewSheet.getByText("conflux host-defense")).toBeVisible()
    await expect(overviewSheet.getByRole("button", { name: "Revoke node" })).toBeVisible()
    await expect(overviewSheet.getByRole("button", { name: "Download manifest again" })).toBeVisible()
    await overviewSheet.getByRole("tab", { name: "Overview" }).click()
    await expect(overviewSheet.getByRole("heading", { name: "Credential" })).toBeVisible()
    await expect(overviewSheet.getByText("AnchorID", { exact: true })).toBeVisible()
    await page.keyboard.press("Escape")

    await page.goto("/defence/nodes")
    await expect(page.getByRole("heading", { level: 1, name: "Defence nodes" })).toBeVisible()
    await page.getByRole("button", { name: /gateway-1/ }).first().click()
    const sheet = page.locator("[data-slot=sheet-content]")
    await expect(sheet).toBeVisible()
    await expect(sheet.getByRole("tab", { name: "Defence" })).toHaveAttribute("aria-selected", "true")
    for (const tabName of ["Overview", "Defence", "Telemetry", "Flows", "Access", "Renewals"]) {
      await expect(sheet.getByRole("tab", { name: new RegExp(`^${tabName}`) })).toBeVisible()
    }
    await expect(sheet.getByText("Active protections")).toBeVisible()
    await expect(sheet.getByText("Caught", { exact: true })).toBeVisible()
    await expect(sheet.getByText("conflux host-defense")).toBeVisible()
    await expect(sheet.getByRole("button", { name: "Revoke node" })).toBeVisible()
    await expect(sheet.getByRole("button", { name: "Download manifest again" })).toBeVisible()
    await sheet.getByRole("tab", { name: "Overview" }).click()
    await expect(sheet.getByRole("heading", { name: "Credential" })).toBeVisible()
    await expect(sheet.getByText("AnchorID", { exact: true })).toBeVisible()
    await page.keyboard.press("Escape")

    await page.goto("/defence/protections")
    await expect(page.getByRole("heading", { level: 1, name: "Protections" })).toBeVisible()
    await expect(page.getByRole("tab", { name: /^Active defence/ })).toHaveAttribute("aria-selected", "true")
    await expect(page.getByRole("tab", { name: /^Host defence/ })).toBeVisible()
    const list = isMobile(page) ? page.getByRole("list", { name: "Active defence policies" }) : page.locator("table")
    await expect(list.getByText("SSH slow-trickle tarpit")).toBeVisible()
    // Active defence tab shows overlay CLI policies and excludes local host-defence bindings.
    await expect(list.getByRole("button", { name: /cli-freeze-gateway-1/ })).toBeVisible()
    await expect(list.getByText("cli-rdp-decoy")).toHaveCount(0)
    await expect(list.getByRole("button", { name: /Delete.*cli-freeze-gateway-1/ })).toHaveCount(0)
    // Persistent protections have no Extend +1h button or TTL countdown.
    await expect(page.getByRole("button", { name: "Extend +1h" })).toHaveCount(0)

    if (!isMobile(page)) {
      const actionsHeader = page.getByRole("columnheader", { name: "Actions" })
      await expect(actionsHeader).not.toHaveAttribute("aria-sort", /.*/)
      const catchesHeader = page.getByRole("columnheader", { name: "Catches (24h)" })
      await expect(catchesHeader).toHaveAttribute("aria-sort", "descending")
      await catchesHeader.getByRole("button").click()
      await expect(catchesHeader).toHaveAttribute("aria-sort", "ascending")
      await catchesHeader.getByRole("button").click()
      await expect(catchesHeader).toHaveAttribute("aria-sort", "descending")
    } else {
      const mobileDel = list.getByRole("button", { name: "Delete SSH slow-trickle tarpit" })
      await expect(mobileDel).toBeVisible()
      const box = await mobileDel.boundingBox()
      expect(box).not.toBeNull()
      expect(box!.width).toBeGreaterThanOrEqual(44)
      expect(box!.height).toBeGreaterThanOrEqual(44)
    }

    // Opening a persistent protection calls GET /defence/catches (not /defence/overview) and shows no Extend +1h.
    let overviewCalls = 0
    const onReq = (r: import("@playwright/test").Request) => {
      if (new URL(r.url()).pathname === "/api/guardian/defence/overview") overviewCalls++
    }
    page.on("request", onReq)
    const catchesReq = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/guardian/defence/catches")
    await list.getByRole("button", { name: /SSH slow-trickle tarpit/ }).first().click()
    await catchesReq
    expect(overviewCalls).toBe(0)
    const persistentSheet = page.locator("[data-slot=sheet-content]")
    await expect(persistentSheet).toBeVisible()
    await expect(persistentSheet).toContainText("Active defence policy")
    await expect(persistentSheet.getByRole("button", { name: "Extend +1h" })).toHaveCount(0)
    await page.keyboard.press("Escape")
    page.off("request", onReq)

    // Timed Field SSH canary sheet supports Extend +1h twice sequentially (+1h then +2h).
    await list.getByRole("button", { name: /Field SSH canary/ }).first().click()
    const canarySheet = page.locator("[data-slot=sheet-content]")
    await expect(canarySheet).toBeVisible()
    const extReq1 = page.waitForRequest((r) => r.url().endsWith("/extend") && r.method() === "POST")
    await canarySheet.getByRole("button", { name: "Extend +1h" }).click()
    const extMs1 = Date.parse((await extReq1).postDataJSON().notAfter)
    await expect(canarySheet).toContainText(/Ends in 1h/)
    const extReq2 = page.waitForRequest((r) => r.url().endsWith("/extend") && r.method() === "POST")
    await canarySheet.getByRole("button", { name: "Extend +1h" }).click()
    const extMs2 = Date.parse((await extReq2).postDataJSON().notAfter)
    expect(extMs2 - extMs1).toBe(3_600_000)
    await page.keyboard.press("Escape")

    // Overlay CLI active-defence policy opens read-only sheet with CLI commands (both desktop and mobile).
    // The fixture node's synthetic 45-char anchor1... ID fails ANCHOR_ID, so cliRemoveCmd is omitted for parity.
    await list.getByRole("button", { name: /cli-freeze-gateway-1/ }).first().click()
    const overlayDetail = page.locator("[data-slot=sheet-content]")
    await expect(overlayDetail).toBeVisible()
    await expect(overlayDetail).toContainText("Active defence policy")
    await expect(overlayDetail).toContainText("conflux active-defense -kind freeze-egress")
    await expect(overlayDetail).not.toContainText("conflux active-defense -delete -kind freeze-egress -suspect")
    await expect(overlayDetail.getByRole("button", { name: "Delete protection" })).toHaveCount(0)
    await page.keyboard.press("Escape")

    // Add protection dialog defaults to permanent (notAfter: null) while still supporting an optional TTL.
    await page.getByRole("button", { name: "Add protection" }).first().click()
    const addDialog = dialog(page, "Add active protection")
    await expect(addDialog).toBeVisible()
    await expect(addDialog.getByLabel("Duration")).toHaveValue("permanent")
    await addDialog.getByLabel("Banner text").fill("SSH-2.0-OpenSSH_8.9")
    const createReq = page.waitForRequest((r) => r.url().includes("/policies") && r.method() === "POST")
    await addDialog.getByRole("button", { name: "Add protection" }).click()
    const sent = await createReq
    expect(sent.postDataJSON().notAfter).toBeNull()
    await expect(addDialog).toHaveCount(0)

    // Optional finite duration submits a non-null future ISO notAfter.
    await page.getByRole("button", { name: "Add protection" }).first().click()
    await expect(addDialog).toBeVisible()
    await expect(addDialog.getByLabel("Duration")).toHaveValue("permanent")
    await addDialog.getByLabel("Duration").selectOption("60")
    await addDialog.getByLabel("Port (optional)").fill("2223")
    await addDialog.getByLabel("Banner text").fill("SSH-2.0-Timed")
    const timedReq = page.waitForRequest((r) => r.url().includes("/policies") && r.method() === "POST")
    await addDialog.getByRole("button", { name: "Add protection" }).click()
    const timedSent = await timedReq
    expect(typeof timedSent.postDataJSON().notAfter).toBe("string")
    expect(Date.parse(timedSent.postDataJSON().notAfter)).toBeGreaterThan(FIXTURE_NOW)
    await expect(addDialog).toHaveCount(0)

    // Delete stops & removes a Guardian-managed protection with confirmation.
    const del = page.waitForResponse((r) => r.url().includes("/policies/") && r.request().method() === "DELETE")
    await list.getByRole("button", { name: "Delete Tarpit — SSH-2.0-Timed" }).click()
    const confirm = dialog(page, "Delete protection")
    await expect(confirm).toBeVisible()
    await confirm.getByRole("button", { name: "Delete protection" }).click()
    expect((await del).ok()).toBe(true)

    // Host defence tab separates local underlay bindings from replicated Active defence policies.
    await page.getByRole("tab", { name: /^Host defence/ }).click()
    await expect(page).toHaveURL(/tab=host/)
    const hostList = isMobile(page) ? page.getByRole("list", { name: "Host defence bindings" }) : page.locator("table")
    await expect(hostList.getByRole("button", { name: /cli-rdp-decoy/ })).toBeVisible()
    await expect(hostList.getByText("SSH slow-trickle tarpit")).toHaveCount(0)
    await expect(hostList.getByText("cli-freeze-gateway-1")).toHaveCount(0)
    await expect(hostList.getByRole("button", { name: /Delete/ })).toHaveCount(0)
    await hostList.getByRole("button", { name: /cli-rdp-decoy/ }).first().click()
    const hostDetail = page.locator("[data-slot=sheet-content]")
    await expect(hostDetail).toBeVisible()
    await expect(hostDetail).toContainText("Local host defence")
    await expect(hostDetail).toContainText("conflux host-defense")
    await expect(hostDetail).toContainText("cli-rdp-decoy")
    await expect(hostDetail.getByRole("button", { name: "Delete protection" })).toHaveCount(0)
    await page.keyboard.press("Escape")

    // Switching realm with ?node= clears the invalidated node filter.
    await page.goto("/defence/protections?realm=office&node=n-gateway-1")
    await expect(page.getByRole("combobox", { name: "Filter by node" })).toHaveValue("n-gateway-1")
    await page.goto("/defence/protections?realm=field&node=n-gateway-1")
    await expect(page.getByRole("combobox", { name: "Filter by node" })).toHaveValue("")
    await expect(page).not.toHaveURL(/node=n-gateway-1/)
  })

  test("Defence protections Round 2 regressions: retry state, search debounce, sort indicator, viewport scroll, realm switch, non-v4 node, and stale snapshot extend", async ({ page }) => {
    const list = () => (isMobile(page) ? page.getByRole("list", { name: "Active defence policies" }) : page.locator("table"))

    // 1. Desktop zero outer page scroll & ?sort=title_asc renders aria-sort="none" with no descending arrow.
    await page.goto("/defence/protections?sort=title_asc")
    await expect(list().getByText("SSH slow-trickle tarpit")).toBeVisible()
    if (!isMobile(page)) {
      const catchesHeader = page.getByRole("columnheader", { name: "Catches (24h)" })
      await expect(catchesHeader).toHaveAttribute("aria-sort", "none")
      await expect(catchesHeader.locator("svg")).toHaveCount(0)
      const overflow = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)
      expect(overflow).toBeLessThanOrEqual(0)
    }

    // 2. Debounced search preserves trailing space ("SSH " + "slow").
    const search = page.getByRole("searchbox", { name: "Search active defence policies" })
    await search.fill("SSH ")
    await page.waitForTimeout(350)
    await expect(search).toHaveValue("SSH ")
    await expect(page).toHaveURL(/q=SSH/)
    await search.pressSequentially("slow")
    await page.waitForTimeout(350)
    await expect(search).toHaveValue("SSH slow")
    await expect(page).toHaveURL(/q=SSH(\+|%20)slow/)
    await expect(list().getByText("SSH slow-trickle tarpit")).toBeVisible()
    await expect(list().getByText("SMB decoy canary")).toHaveCount(0)

    // 2b. Fast typing after Enter (flushSearch) is not reverted by the earlier async URL commit,
    // and same-q popstate cancels a pending debounce timer and resets the draft to the URL's q.
    await search.fill("")
    await expect(page).not.toHaveURL(/q=/)
    await search.fill("SSH")
    await search.press("Enter")
    await search.pressSequentially(" slow")
    await page.waitForTimeout(350)
    await expect(search).toHaveValue("SSH slow")
    await expect(page).toHaveURL(/q=SSH(\+|%20)slow/)
    await search.fill("zzz-same-q-draft")
    await page.evaluate(() => {
      window.dispatchEvent(new PopStateEvent("popstate"))
    })
    await expect(search).toHaveValue("SSH slow")
    await page.waitForTimeout(350)
    await expect(page).toHaveURL(/q=SSH(\+|%20)slow/)

    // 3. External URL q change cancels stale 250ms debounce timer (cannot be clobbered).
    await search.fill("zzz-stale-draft")
    await page.evaluate(() => {
      window.history.pushState(null, "", "/defence/protections?q=canary")
      window.dispatchEvent(new PopStateEvent("popstate"))
    })
    await expect(page).toHaveURL(/q=canary/)
    await page.waitForTimeout(350)
    await expect(page).toHaveURL(/q=canary/)
    await expect(search).toHaveValue("canary")

    // 4. In-page RealmScope change closes open sheet (via history/popstate since sheet is modal).
    await page.goto("/defence/protections?realm=office")
    await expect(list().getByText("SSH slow-trickle tarpit")).toBeVisible()
    await list().getByRole("button", { name: /SSH slow-trickle tarpit/ }).first().click()
    await expect(page.locator("[data-slot=sheet-content]")).toBeVisible()
    await page.evaluate(() => {
      window.history.pushState(null, "", "/defence/protections?realm=field")
      window.dispatchEvent(new PopStateEvent("popstate"))
    })
    await expect(page.locator("[data-slot=sheet-content]")).toHaveCount(0)

    // 4b. popstate tab=active -> tab=host closes an open sheet.
    await page.goto("/defence/protections?realm=office&tab=active")
    await expect(list().getByText("SSH slow-trickle tarpit")).toBeVisible()
    await list().getByRole("button", { name: /SSH slow-trickle tarpit/ }).first().click()
    await expect(page.locator("[data-slot=sheet-content]")).toBeVisible()
    await page.evaluate(() => {
      window.history.pushState(null, "", "/defence/protections?realm=office&tab=host")
      window.dispatchEvent(new PopStateEvent("popstate"))
    })
    await expect(page.locator("[data-slot=sheet-content]")).toHaveCount(0)

    // 4c. Mobile switchTab scrolls back to top (window.scrollY === 0).
    if (isMobile(page)) {
      await page.goto("/defence/protections?realm=office&tab=active")
      await expect(list().getByText("SSH slow-trickle tarpit")).toBeVisible()
      await page.evaluate(() => window.scrollTo(0, 400))
      await page.waitForFunction(() => window.scrollY > 0)
      await page.getByRole("tab", { name: /Host defence/ }).click()
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
    }

    // 4d. Unresolved node binding (nodeId: "", scope: "node") skips /defence/catches and explains unavailability.
    let unresolvedCatchesReqs = 0
    const onUnresolvedCatches = (r: import("@playwright/test").Request) => {
      if (new URL(r.url()).pathname === "/api/guardian/defence/catches") unresolvedCatchesReqs += 1
    }
    page.on("request", onUnresolvedCatches)
    const validAnchorId = `anchor${"a".repeat(51)}a`
    await page.route(/\/api\/guardian\/defence\/protections(\?.*)?$/, (route) =>
      route.fulfill({
        json: {
          items: [
            {
              id: "9a000000-0000-4000-8000-000000000099",
              nodeId: "",
              nodeName: "decommissioned-01",
              realmId: "office",
              kind: "tarpit",
              layer: "active",
              scope: "node",
              title: "Orphaned node tarpit",
              source: "guardian",
              managed: true,
              status: "active",
              target: "10.20.0.99/32:22",
              config: [],
              notAfter: null,
              ttlLabel: "Persistent",
              ttlPct: 100,
              catches24h: 0,
            },
            {
              id: "9a000000-0000-4000-8000-000000000098",
              nodeId: "",
              nodeName: "Realm-wide",
              realmId: "office",
              kind: "canary",
              layer: "active",
              scope: "realm",
              title: "Realm-wide canary",
              source: "guardian",
              managed: true,
              status: "active",
              target: "Realm-wide",
              config: [],
              notAfter: null,
              ttlLabel: "Persistent",
              ttlPct: 100,
              catches24h: 0,
            },
            {
              id: `cli-wire:office:freeze-egress:${validAnchorId}`,
              nodeId: "n-ws-ops-02",
              nodeName: "ws-ops-02",
              realmId: "office",
              kind: "freeze-egress",
              layer: "active",
              scope: "node",
              title: "CLI freeze valid anchor",
              source: "cli",
              managed: false,
              bindingId: "cli-freeze-valid",
              cliScope: "overlay",
              cliInspectCmd: "conflux active-defense -kind freeze-egress",
              cliRemoveCmd: `conflux active-defense -delete -kind freeze-egress -suspect ${validAnchorId}`,
              status: "active",
              target: "Egress frozen",
              config: [],
              notAfter: null,
              ttlLabel: "CLI-managed",
              ttlPct: 100,
              catches24h: 0,
            },
          ],
          total: 3,
          page: 1,
          pageSize: 20,
          counts: { all: 3, guardian: 2, cli: 1 },
          layerCounts: { active: 3, host: 0 },
          hostDefenseByNode: {},
        },
      }),
    )
    await page.goto("/defence/protections?realm=office&tab=active")
    await list().getByRole("button", { name: /Orphaned node tarpit/ }).first().click()
    const orphanSheet = page.locator("[data-slot=sheet-content]")
    await expect(orphanSheet.getByText("Node is no longer active; per-node catches are unavailable.")).toBeVisible()
    await page.waitForTimeout(150)
    expect(unresolvedCatchesReqs).toBe(0)
    await page.keyboard.press("Escape")
    // Positive control: realm-wide binding (nodeId: "", scope: "realm") requests /defence/catches with realm and no node.
    const realmCatchesReq = page.waitForRequest((r) => {
      const u = new URL(r.url())
      return u.pathname === "/api/guardian/defence/catches" && u.searchParams.get("realm") === "office" && !u.searchParams.has("node")
    })
    await list().getByRole("button", { name: /Realm-wide canary/ }).first().click()
    await realmCatchesReq
    const realmSheet = page.locator("[data-slot=sheet-content]")
    await expect(realmSheet.getByText("Recent catches in realm")).toBeVisible()
    await page.keyboard.press("Escape")
    // Verify valid 58-char ANCHOR_ID overlay CLI binding renders its cliRemoveCmd.
    await list().getByRole("button", { name: /CLI freeze valid anchor/ }).first().click()
    await expect(page.locator("[data-slot=sheet-content]")).toContainText(
      `conflux active-defense -delete -kind freeze-egress -suspect ${validAnchorId}`,
    )
    await page.keyboard.press("Escape")
    page.off("request", onUnresolvedCatches)
    await page.unroute(/\/api\/guardian\/defence\/protections(\?.*)?$/)

    // 5. Failed /defence/catches Retry button disables with "Retrying…".
    expectRefusal(page, 503)
    let releaseRetry: (() => void) | null = null
    let catchesHits = 0
    await page.route(/\/api\/guardian\/defence\/catches(\?.*)?$/, async (route) => {
      catchesHits += 1
      if (catchesHits === 1) {
        await route.fulfill({ status: 503, json: { statusCode: 503, message: "Catches unavailable" } })
        return
      }
      await new Promise<void>((resolve) => {
        releaseRetry = resolve
      })
      await route.fulfill({ json: { catches: [] } })
    })
    await page.goto("/defence/protections?realm=office")
    await list().getByRole("button", { name: /SSH slow-trickle tarpit/ }).first().click()
    const failSheet = page.locator("[data-slot=sheet-content]")
    const retryBtn = failSheet.getByRole("button", { name: "Retry" })
    await expect(retryBtn).toBeVisible()
    await retryBtn.click()
    const retryingBtn = failSheet.getByRole("button", { name: "Retrying…" })
    await expect(retryingBtn).toBeDisabled()
    await expect.poll(() => releaseRetry).not.toBeNull()
    releaseRetry!()
    await expect(failSheet.getByText(/No recent probe catches/)).toBeVisible()
    await page.unroute(/\/api\/guardian\/defence\/catches(\?.*)?$/)

    // 6. Sequential Extend +1h on filtered-out item advances selectedSnapshot by +2h.
    let canaryNotAfter = new Date(FIXTURE_NOW + 3_600_000).toISOString()
    await page.route(/\/api\/guardian\/defence\/protections(\?.*)?$/, async (route) => {
      const url = new URL(route.request().url())
      const isFiltered = url.searchParams.get("q") === "no-match-xyz"
      await route.fulfill({
        json: {
          items: isFiltered
            ? []
            : [
                {
                  id: "9a000000-0000-4000-8000-000000000014",
                  nodeId: "n-gateway-1",
                  nodeName: "gateway-1",
                  realmId: "field",
                  kind: "canary",
                  layer: "active",
                  scope: "node",
                  title: "Field SSH canary",
                  source: "guardian",
                  managed: true,
                  status: "active",
                  target: "10.20.0.250/32:22",
                  config: [],
                  notAfter: canaryNotAfter,
                  ttlLabel: "Ends in 1h 0m",
                  ttlPct: 50,
                  catches24h: 1,
                },
              ],
          total: isFiltered ? 0 : 1,
          page: 1,
          pageSize: 20,
          counts: { all: isFiltered ? 0 : 1, guardian: isFiltered ? 0 : 1, cli: 0 },
          layerCounts: { active: isFiltered ? 0 : 1, host: 0 },
          hostDefenseByNode: {},
        },
      })
    })
    await page.route(/\/api\/guardian\/realms\/field\/policies\/[^/]+\/extend$/, async (route) => {
      const body = route.request().postDataJSON() as { notAfter: string }
      canaryNotAfter = body.notAfter
      await route.fulfill({
        json: {
          id: "9a000000-0000-4000-8000-000000000014",
          realmId: "field",
          kind: "canary",
          name: "Field SSH canary",
          targetKey: "anchor",
          targetNodeId: "n-gateway-1",
          spec: {},
          status: "active",
          notAfter: body.notAfter,
          publishedAt: null,
          reached: 1,
          taintsRedacted: false,
          createdBy: "admin",
          createdAt: new Date(FIXTURE_NOW - 3_600_000).toISOString(),
          updatedBy: "admin",
          updatedAt: new Date(FIXTURE_NOW).toISOString(),
          deletedAt: null,
        },
      })
    })
    await page.goto("/defence/protections?realm=field")
    await list().getByRole("button", { name: /Field SSH canary/ }).first().click()
    const snapSheet = page.locator("[data-slot=sheet-content]")
    await expect(snapSheet).toBeVisible()
    // Filter out the open item from the table so the sheet renders selectedSnapshot.
    await page.evaluate(() => {
      window.history.pushState(null, "", "/defence/protections?realm=field&q=no-match-xyz")
      window.dispatchEvent(new PopStateEvent("popstate"))
    })
    await expect(page.getByText("No active-defence policies match these filters.")).toBeVisible()
    const sReq1 = page.waitForRequest((r) => r.url().endsWith("/extend") && r.method() === "POST")
    await snapSheet.getByRole("button", { name: "Extend +1h" }).click()
    const sMs1 = Date.parse((await sReq1).postDataJSON().notAfter)
    await expect(snapSheet.getByRole("button", { name: "Extend +1h" })).toBeEnabled()
    const sReq2 = page.waitForRequest((r) => r.url().endsWith("/extend") && r.method() === "POST")
    await snapSheet.getByRole("button", { name: "Extend +1h" }).click()
    const sMs2 = Date.parse((await sReq2).postDataJSON().notAfter)
    expect(sMs2 - sMs1).toBe(3_600_000)
    await page.unroute(/\/api\/guardian\/defence\/protections(\?.*)?$/)
    await page.unroute(/\/api\/guardian\/realms\/field\/policies\/[^/]+\/extend$/)

    // 7. Non-v4 ?node= is not sent when GET /nodes is empty.
    const sentNodes: Array<string | null> = []
    await page.route(/\/api\/guardian\/realms\/[^/]+\/nodes(\?.*)?$/, (route) => route.fulfill({ json: [] }))
    await page.route(/\/api\/guardian\/defence\/protections(\?.*)?$/, (route) => {
      sentNodes.push(new URL(route.request().url()).searchParams.get("node"))
      return route.fulfill({
        json: {
          items: [],
          total: 0,
          page: 1,
          pageSize: 20,
          counts: { all: 0, guardian: 0, cli: 0 },
          layerCounts: { active: 0, host: 0 },
          hostDefenseByNode: {},
        },
      })
    })
    await page.goto("/defence/protections?node=11111111-1111-1111-1111-111111111111")
    await expect(page.getByText("No active defence policies")).toBeVisible()
    expect(sentNodes.length).toBeGreaterThan(0)
    expect(sentNodes.every((n) => n === null)).toBe(true)
  })

  test("split MCP agent pages show 4-step deployment guides strictly scoped to each product", async ({ page }) => {
    await page.goto("/discover/agent")
    await expect(page.getByRole("heading", { level: 1, name: "PQC Agent" })).toBeVisible()
    await expect(page.getByText("Deploy the PQC Migration Agent")).toBeVisible()
    await expect(page.locator("ol[aria-label='Deployment steps'] li")).toHaveCount(4)
    await expect(page.locator("body")).not.toContainText("CAPABILITY_")
    await expect(page.locator("body")).not.toContainText(/tools offered|available tools/i)
    await expect(page.getByRole("switch", { name: /^Intrusion hunting/ })).toHaveCount(0)
    await expect(page.getByRole("switch", { name: /^Let it block/ })).toHaveCount(0)
    await page.getByRole("tab", { name: "Runs" }).click()
    await expect(page.locator("body")).not.toContainText("Intrusion hunting")
    await expect(page.locator("body")).not.toContainText("Scan from ws-ops-02 continues")
    await expect(page.getByRole("columnheader", { name: "Findings" })).toHaveCount(0)

    await page.goto("/defence/agent?tab=setup")
    await expect(page.getByRole("heading", { level: 1, name: "Intrusion Agent" })).toBeVisible()
    await expect(page.getByText("Deploy the Intrusion Detection Agent")).toBeVisible()
    await expect(page.locator("ol[aria-label='Deployment steps'] li")).toHaveCount(4)
    await expect(page.locator("body")).not.toContainText("CAPABILITY_")
    await expect(page.locator("body")).not.toContainText(/tools offered|available tools/i)
    await expect(page.getByRole("switch", { name: /^Quantum-safety/ })).toHaveCount(0)
  })

  test("Network overview removes AI sections and keeps real node hostnames in the visualiser", async ({ page }) => {
    await page.goto("/network")
    await expect(page.getByRole("heading", { level: 1, name: "Network" })).toBeVisible()
    await expect(page.getByText("AI agent intrusion detection")).toHaveCount(0)
    await page.getByRole("button", { name: "List view" }).click()
    await expect(page.getByRole("button", { name: /Open gateway-1/ })).toBeVisible()
    await expect(page.locator("body")).not.toContainText(/low finding|medium finding|high finding|critical finding/i)
  })

  test("Data opens its own storage node dialog and Network step 3 is Purposes", async ({ page }) => {
    await page.goto("/data")
    await page.getByRole("button", { name: "Commission storage node" }).click()
    await expect(dialog(page, "Commission storage node")).toBeVisible()
    await page.keyboard.press("Escape")

    await page.goto("/network")
    await page.getByRole("button", { name: "Commission node" }).click()
    const form = dialog(page, "Commission node")
    if (!isMobile(page)) await expect(form.getByText("Purposes")).toBeVisible()
    await form.getByRole("button", { name: "Next" }).click()
    await form.getByLabel("Name", { exact: true }).fill("multi-01")
    await form.getByRole("button", { name: "Next" }).click()
    await expect(form.getByText("Defence sensor")).toBeVisible()
    await expect(form.getByText("Storage node (PQC RAID)")).toBeVisible()
    await expect(form).not.toContainText("CAPABILITY_")
  })

  test("disabled Defence section renders VeilnetMark surface and zero raw capability names", async ({ page }) => {
    await capabilitiesAs(page, { defense: false })
    await page.goto("/defence")
    await expect(page.getByRole("heading", { name: "Defence is not enabled on this guardian" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Acquire new credentials" })).toBeVisible()
    await expect(page.locator("body")).not.toContainText("CAPABILITY_")
  })

  test("Defence nodes table groups repeated bindings by (kind, source) with ×N count", async ({ page }) => {
    test.skip(isMobile(page), "desktop table badges")
    const mkBinding = (id: string, kind: "canary" | "tarpit" | "host-defense", source: "cli" | "guardian") => ({
      id,
      nodeId: "n-gateway-1",
      nodeName: "gateway-1",
      realmId: "office",
      kind,
      layer: source === "cli" ? "host" : "active",
      scope: "node",
      title: id,
      source,
      managed: source === "guardian",
      status: "active",
      target: "10.20.0.1:445",
      config: [],
      notAfter: null,
      ttlLabel: source === "cli" ? "CLI-managed" : "Persistent",
      ttlPct: 100,
      catches24h: 0,
    })
    await page.route(/\/api\/guardian\/defence\/overview(\?.*)?$/, (route) =>
      route.fulfill({
        json: {
          bindings: [
            mkBinding("c-1", "canary", "cli"),
            mkBinding("c-2", "canary", "cli"),
            mkBinding("c-3", "canary", "cli"),
            mkBinding("t-1", "tarpit", "cli"),
            mkBinding("t-2", "tarpit", "cli"),
            mkBinding("h-1", "host-defense", "cli"),
            mkBinding("g-1", "canary", "guardian"),
          ],
          catches: [],
          totalCatches24h: 0,
          catchesByNode24h: {},
          hostDefenseByNode: {},
        },
      }),
    )
    await page.goto("/defence/nodes")
    const row = page.locator("tbody tr", { hasText: "gateway-1" })
    await expect(row).toBeVisible()
    const badges = row.locator("[data-slot=badge]")
    await expect(badges).toHaveCount(4)
    await expect(badges.nth(0)).toHaveText("Canary · CLI ×3")
    await expect(badges.nth(1)).toHaveText("Tarpit · CLI ×2")
    await expect(badges.nth(2)).toHaveText("Host defence · CLI")
    await expect(badges.nth(3)).toHaveText("Canary")
  })

  test("CatchDetailSheet matches realm-wide canary bindings and resolves redirect-fallback-tarpit catches to redirect bindings", async ({
    page,
  }) => {
    const nowIso = new Date(FIXTURE_NOW - 5 * 60_000).toISOString()
    await page.route(/\/api\/guardian\/defence\/overview(\?.*)?$/, (route) =>
      route.fulfill({
        json: {
          bindings: [
            {
              id: "9a000000-0000-4000-8000-000000000101",
              nodeId: "",
              nodeName: "Realm-wide",
              realmId: "office",
              kind: "canary",
              layer: "active",
              scope: "realm",
              title: "Office realm-wide decoy canary",
              source: "guardian",
              managed: true,
              status: "active",
              target: "10.20.0.250/32:445",
              config: [{ k: "Rules", v: "1" }],
              notAfter: null,
              ttlLabel: "Persistent",
              ttlPct: 100,
              catches24h: 1,
            },
            {
              id: "9a000000-0000-4000-8000-000000000102",
              nodeId: "n-ws-ops-02",
              nodeName: "ws-ops-02",
              realmId: "office",
              kind: "redirect",
              layer: "active",
              scope: "node",
              title: "Honeypot redirect for ws-ops-02",
              source: "guardian",
              managed: true,
              ruleIds: ["red-ws-02"],
              status: "active",
              target: "10.20.0.0/24 -> honeypot:2222",
              config: [{ k: "Fallback", v: "tarpit" }],
              notAfter: null,
              ttlLabel: "Persistent",
              ttlPct: 100,
              catches24h: 1,
            },
            {
              id: "9a000000-0000-4000-8000-000000000103",
              nodeId: "n-gateway-1",
              nodeName: "gateway-1",
              realmId: "office",
              kind: "redirect",
              layer: "active",
              scope: "node",
              title: "Unrelated gateway redirect",
              source: "guardian",
              managed: true,
              ruleIds: ["red-gw-unrelated"],
              status: "active",
              target: "10.20.0.99/32 -> honeypot:2222",
              config: [{ k: "Fallback", v: "drop" }],
              notAfter: null,
              ttlLabel: "Persistent",
              ttlPct: 100,
              catches24h: 0,
            },
            {
              id: "9a000000-0000-4000-8000-000000000104",
              nodeId: "n-gateway-1",
              nodeName: "gateway-1",
              realmId: "office",
              kind: "tarpit",
              layer: "active",
              scope: "node",
              title: "Unrelated gateway tarpit",
              source: "guardian",
              managed: true,
              status: "active",
              target: "10.20.0.1/32:2222",
              config: [],
              notAfter: null,
              ttlLabel: "Persistent",
              ttlPct: 100,
              catches24h: 0,
            },
            {
              id: "9a000000-0000-4000-8000-000000000105",
              nodeId: "n-gateway-1",
              nodeName: "gateway-1",
              realmId: "office",
              kind: "canary",
              layer: "active",
              scope: "node",
              title: "Gateway L3/L4 decoy canary",
              source: "guardian",
              managed: true,
              ruleIds: ["gw-l3-canary"],
              status: "active",
              target: "10.20.0.251/32:3389",
              config: [{ k: "Rules", v: "1" }],
              notAfter: null,
              ttlLabel: "Persistent",
              ttlPct: 100,
              catches24h: 0,
            },
            {
              id: "cli-wire:office:dns-canary:anchor-ws-ops-02",
              nodeId: "n-ws-ops-02",
              nodeName: "ws-ops-02",
              realmId: "office",
              kind: "canary",
              layer: "active",
              scope: "node",
              title: "DNS canary (corp-dns)",
              source: "cli",
              managed: false,
              bindingId: "trap.internal",
              ruleIds: ["trap.internal"],
              cliScope: "overlay",
              cliInspectCmd: "conflux dns",
              status: "active",
              target: "trap.internal",
              config: [
                { k: "Policy ID", v: "corp-dns" },
                { k: "Canary records", v: "1" },
                { k: "Source", v: "Overlay CLI" },
              ],
              notAfter: null,
              ttlLabel: "Persistent",
              ttlPct: 100,
              catches24h: 1,
            },
            {
              id: "cli-wire:office:dns-canary:realm",
              nodeId: "",
              nodeName: "Realm-wide",
              realmId: "office",
              kind: "canary",
              layer: "active",
              scope: "realm",
              title: "Realm-wide CLI DNS canary",
              source: "cli",
              managed: false,
              bindingId: "cli-trap.internal",
              ruleIds: ["cli-trap.internal"],
              cliScope: "overlay",
              cliInspectCmd: "conflux dns",
              status: "active",
              target: "cli-trap.internal",
              config: [
                { k: "Policy ID", v: "realm-dns" },
                { k: "Reason", v: "dns-canary" },
                { k: "Source", v: "Overlay CLI" },
              ],
              notAfter: null,
              ttlLabel: "Persistent",
              ttlPct: 100,
              catches24h: 0,
            },
            {
              id: "cli-wire:office:dns-canary:unlabeled",
              nodeId: "",
              nodeName: "Realm-wide",
              realmId: "office",
              kind: "canary",
              layer: "active",
              scope: "realm",
              title: "Unlabeled realm-wide CLI DNS canary",
              source: "cli",
              managed: false,
              cliScope: "overlay",
              cliInspectCmd: "conflux dns",
              status: "active",
              target: "cli-unlabeled.internal",
              config: [
                { k: "Policy ID", v: "realm-dns" },
                { k: "Reason", v: "dns-canary" },
                { k: "Source", v: "Overlay CLI" },
              ],
              notAfter: null,
              ttlLabel: "Persistent",
              ttlPct: 100,
              catches24h: 0,
            },
          ],
          catches: [
            {
              id: "cat-rw-canary",
              at: nowIso,
              nodeId: "n-gateway-1",
              nodeName: "gateway-1",
              realmId: "office",
              mechanism: "canary",
              severity: "critical",
              sourceAddr: "10.20.0.44",
              dst: "10.20.0.250:445",
              proto: "TCP",
              summary: "Realm-wide canary triggered on gateway-1",
              detail: "Probe hit realm-wide canary.",
              actionTaken: "Alert raised",
              stage: "policy",
              reason: "canary",
              ruleId: "can-rw-1",
              count: 1,
            },
            {
              id: "cat-red-fallback",
              at: nowIso,
              nodeId: "n-gateway-1",
              nodeName: "gateway-1",
              realmId: "office",
              mechanism: "tarpit",
              severity: "high",
              sourceAddr: "10.20.0.6",
              dst: "10.20.0.20:22",
              proto: "TCP",
              summary: "Redirect fallback stalled suspect in tarpit",
              detail: "Honeypot unreachable; fell back to tarpit.",
              actionTaken: "Held & stalled",
              stage: "policy",
              reason: "redirect-fallback-tarpit",
              ruleId: "red-ws-02",
              count: 2,
            },
            {
              id: "cat-red-non-id",
              at: nowIso,
              nodeId: "n-gateway-1",
              nodeName: "gateway-1",
              realmId: "office",
              mechanism: "redirect",
              severity: "high",
              sourceAddr: "10.20.0.7",
              dst: "10.20.0.21:22",
              proto: "TCP",
              summary: "Redirect rule matching non-ID config value",
              detail: "Rule ID happens to equal another binding's Fallback value.",
              actionTaken: "Redirected",
              stage: "policy",
              reason: "redirect",
              ruleId: "tarpit",
              count: 1,
            },
            {
              id: "cat-dns-canary",
              at: nowIso,
              nodeId: "n-gateway-1",
              nodeName: "gateway-1",
              realmId: "office",
              mechanism: "canary",
              severity: "critical",
              sourceAddr: "10.20.0.8",
              dst: "trap.internal",
              proto: "UDP",
              summary: "DNS canary trap queried",
              detail: "Lookup hit DNS canary record.",
              actionTaken: "dns-canary",
              stage: "policy",
              reason: "dns-canary",
              ruleId: "trap.internal",
              count: 1,
            },
            {
              id: "cat-dns-policy-id",
              at: nowIso,
              nodeId: "n-gateway-1",
              nodeName: "gateway-1",
              realmId: "office",
              mechanism: "canary",
              severity: "critical",
              sourceAddr: "10.20.0.9",
              dst: "other.internal",
              proto: "UDP",
              summary: "DNS canary ruleId matches Policy ID only",
              detail: "Catch ruleId happens to equal binding Policy ID config value.",
              actionTaken: "dns-canary",
              stage: "policy",
              reason: "dns-canary",
              ruleId: "corp-dns",
              count: 1,
            },
            {
              id: "cat-dns-unmatched",
              at: nowIso,
              nodeId: "n-gateway-1",
              nodeName: "gateway-1",
              realmId: "office",
              mechanism: "canary",
              severity: "critical",
              sourceAddr: "10.20.0.10",
              dst: "g-trap.internal",
              proto: "UDP",
              summary: "Unmatched DNS canary catch",
              detail: "Lookup hit a different DNS canary ruleId than any binding.",
              actionTaken: "dns-canary",
              stage: "policy",
              reason: "dns-canary",
              ruleId: "g-trap.internal",
              count: 1,
            },
          ],
          totalCatches24h: 6,
          catchesByNode24h: { "n-gateway-1": 6 },
          hostDefenseByNode: {},
        },
      }),
    )

    await page.goto("/defence")
    const catchesBox = isMobile(page)
      ? page.getByRole("list", { name: "Recent catches" })
      : page.locator("table").first()

    // (a) Realm-wide canary binding is shown in "Related active protections" (not DNS canary).
    await catchesBox.getByRole("button", { name: /Realm-wide canary triggered on gateway-1/ }).click()
    const canarySheet = page.locator("[data-slot=sheet-content]")
    await expect(canarySheet).toBeVisible()
    await expect(canarySheet.getByRole("heading", { name: "Related active protections" })).toBeVisible()
    await expect(canarySheet).toContainText("Office realm-wide decoy canary")
    await expect(canarySheet).not.toContainText("DNS canary (corp-dns)")
    await page.keyboard.press("Escape")

    // (b) redirect-fallback-tarpit resolves to the redirect binding matched by ruleIds (not unrelated tarpit or redirect).
    await catchesBox.getByRole("button", { name: /Redirect fallback stalled suspect in tarpit/ }).click()
    const redirectSheet = page.locator("[data-slot=sheet-content]")
    await expect(redirectSheet).toBeVisible()
    await expect(redirectSheet.getByRole("heading", { name: "Related active protections" })).toBeVisible()
    await expect(redirectSheet).toContainText("Honeypot redirect for ws-ops-02")
    await expect(redirectSheet).not.toContainText("Unrelated gateway tarpit")
    await expect(redirectSheet).not.toContainText("Unrelated gateway redirect")
    await page.keyboard.press("Escape")

    // (c) Non-ID config key ({ k: "Fallback", v: "tarpit" }) does NOT false-match catch ruleId "tarpit".
    await catchesBox.getByRole("button", { name: /Redirect rule matching non-ID config value/ }).click()
    const nonIdSheet = page.locator("[data-slot=sheet-content]")
    await expect(nonIdSheet).toBeVisible()
    await expect(nonIdSheet).not.toContainText("Honeypot redirect for ws-ops-02")
    await expect(nonIdSheet).not.toContainText("Unrelated gateway redirect")
    await page.keyboard.press("Escape")

    // (d) dns-canary catch reported by gateway-1 matches ONLY the dns-canary binding, never gateway-1's L3/L4 canary.
    await catchesBox.getByRole("button", { name: /DNS canary trap queried/ }).click()
    const dnsSheet = page.locator("[data-slot=sheet-content]")
    await expect(dnsSheet).toBeVisible()
    await expect(dnsSheet.getByRole("heading", { name: "Related active protections" })).toBeVisible()
    await expect(dnsSheet).toContainText("DNS canary (corp-dns)")
    await expect(dnsSheet).not.toContainText("Gateway L3/L4 decoy canary")
    await expect(dnsSheet).not.toContainText("Office realm-wide decoy canary")
    await expect(dnsSheet).not.toContainText("Realm-wide CLI DNS canary")
    await page.keyboard.press("Escape")

    // (e) dns-canary catch with ruleId matching only { k: "Policy ID", v: "corp-dns" } does NOT match.
    await catchesBox.getByRole("button", { name: /DNS canary ruleId matches Policy ID only/ }).click()
    const dnsPolicyIdSheet = page.locator("[data-slot=sheet-content]")
    await expect(dnsPolicyIdSheet).toBeVisible()
    await expect(dnsPolicyIdSheet).not.toContainText("DNS canary (corp-dns)")
    await expect(dnsPolicyIdSheet).not.toContainText("Realm-wide CLI DNS canary")
    await page.keyboard.press("Escape")

    // (f) unmatched dns-canary catch does NOT fall back to realm-wide cli-wire bindings (labeled or unlabeled).
    await catchesBox.getByRole("button", { name: /Unmatched DNS canary catch/ }).click()
    const dnsUnmatchedSheet = page.locator("[data-slot=sheet-content]")
    await expect(dnsUnmatchedSheet).toBeVisible()
    await expect(dnsUnmatchedSheet).not.toContainText("Realm-wide CLI DNS canary")
    await expect(dnsUnmatchedSheet).not.toContainText("Unlabeled realm-wide CLI DNS canary")
    await expect(dnsUnmatchedSheet).not.toContainText("DNS canary (corp-dns)")
    await page.keyboard.press("Escape")
  })

  test("Defence nodes table weights cliBindingCount and keeps unobserved live host CLI badge alongside overlay CLI bindings", async ({
    page,
  }) => {
    test.skip(isMobile(page), "desktop table badges")
    await page.route(/\/api\/guardian\/defence\/overview(\?.*)?$/, (route) =>
      route.fulfill({
        json: {
          bindings: [
            {
              id: "cli:n-gateway-1:rdp-decoy",
              nodeId: "n-gateway-1",
              nodeName: "gateway-1",
              realmId: "office",
              kind: "host-defense",
              layer: "host",
              scope: "node",
              title: "rdp-decoy",
              source: "cli",
              managed: false,
              status: "active",
              target: "192.168.20.250:3389",
              config: [],
              notAfter: null,
              ttlLabel: "CLI-managed",
              ttlPct: 100,
              catches24h: 1,
            },
            {
              id: "cli-live:n-gateway-1",
              nodeId: "n-gateway-1",
              nodeName: "gateway-1",
              realmId: "office",
              kind: "host-defense",
              layer: "host",
              scope: "node",
              title: "3 live host-defence CLI bindings",
              source: "cli",
              managed: false,
              status: "active",
              target: "Local host defence",
              config: [],
              notAfter: null,
              ttlLabel: "CLI-managed",
              ttlPct: 100,
              catches24h: 0,
              cliBindingCount: 3,
            },
            {
              id: "cli-live:n-uplink-1",
              nodeId: "n-uplink-1",
              nodeName: "uplink-1",
              realmId: "field",
              kind: "host-defense",
              layer: "host",
              scope: "node",
              title: "5 live host-defence CLI bindings",
              source: "cli",
              managed: false,
              status: "active",
              target: "Local host defence",
              config: [],
              notAfter: null,
              ttlLabel: "CLI-managed",
              ttlPct: 100,
              catches24h: 0,
              cliBindingCount: 5,
            },
            {
              id: "cli-wire:field:freeze-egress:rugged",
              nodeId: "n-rugged-02",
              nodeName: "rugged-02",
              realmId: "field",
              kind: "freeze-egress",
              layer: "active",
              scope: "node",
              title: "cli-freeze-rugged-02",
              source: "cli",
              managed: false,
              cliScope: "overlay",
              status: "active",
              target: "Egress frozen",
              config: [],
              notAfter: null,
              ttlLabel: "CLI-managed",
              ttlPct: 100,
              catches24h: 0,
            },
          ],
          catches: [],
          totalCatches24h: 0,
          catchesByNode24h: {},
          hostDefenseByNode: {
            "n-gateway-1": { bindings: 4, activeConnections: 1, hitsTotal: 10 },
            "n-uplink-1": { bindings: 5, activeConnections: 0, hitsTotal: 0 },
            "n-rugged-02": { bindings: 2, activeConnections: 0, hitsTotal: 0 },
          },
        },
      }),
    )

    await page.goto("/defence/nodes")
    const gwRow = page.locator("tbody tr", { hasText: "gateway-1" })
    await expect(gwRow.locator("[data-slot=badge]")).toHaveCount(1)
    await expect(gwRow.locator("[data-slot=badge]").first()).toHaveText("Host defence · CLI ×4")

    const uplinkRow = page.locator("tbody tr", { hasText: "uplink-1" })
    await expect(uplinkRow.locator("[data-slot=badge]")).toHaveCount(1)
    await expect(uplinkRow.locator("[data-slot=badge]").first()).toHaveText("Host defence · CLI ×5")

    const ruggedRow = page.locator("tbody tr", { hasText: "rugged-02" })
    await expect(ruggedRow.locator("[data-slot=badge]")).toHaveCount(2)
    await expect(ruggedRow.locator("[data-slot=badge]").nth(0)).toHaveText("Freeze egress · CLI")
    await expect(ruggedRow.locator("[data-slot=badge]").nth(1)).toHaveText("2 CLI bindings")
  })

  test("NodeSheet Defence tab loads per-node catches via /defence/catches even when fleet overview catches are empty", async ({
    page,
  }) => {
    const nowIso = new Date(FIXTURE_NOW - 10 * 60_000).toISOString()
    await page.route(/\/api\/guardian\/defence\/overview(\?.*)?$/, (route) =>
      route.fulfill({
        json: {
          bindings: [],
          catches: [],
          totalCatches24h: 0,
          catchesByNode24h: {},
          hostDefenseByNode: {},
        },
      }),
    )
    const catchesReq = page.waitForRequest((r) => {
      const u = new URL(r.url())
      return (
        u.pathname === "/api/guardian/defence/catches" &&
        u.searchParams.get("realm") === "office" &&
        u.searchParams.get("node") === "n-gateway-1"
      )
    })
    await page.route(/\/api\/guardian\/defence\/catches(\?.*)?$/, (route) =>
      route.fulfill({
        json: {
          catches: [
            {
              id: "cat-per-node-1",
              at: nowIso,
              nodeId: "n-gateway-1",
              nodeName: "gateway-1",
              realmId: "office",
              mechanism: "canary",
              severity: "high",
              sourceAddr: "10.20.0.88",
              dst: "10.20.0.250:22",
              proto: "TCP",
              summary: "Per-node SSH probe beyond fleet overview window",
              detail: "Caught on gateway-1 outside the top-50 fleet catches slice.",
              actionTaken: "Alert raised",
            },
          ],
        },
      }),
    )

    await page.goto("/defence/nodes")
    await page.getByRole("button", { name: /gateway-1/ }).first().click()
    await catchesReq
    const sheet = page.locator("[data-slot=sheet-content]")
    await expect(sheet).toBeVisible()
    await expect(sheet.getByRole("tab", { name: "Defence" })).toHaveAttribute("aria-selected", "true")
    await expect(sheet.getByText("Per-node SSH probe beyond fleet overview window")).toBeVisible()
    await expect(sheet.getByText("1 catch")).toBeVisible()
  })

  test("Add active protection only lists defence-enabled nodes and handles realms with none", async ({
    page,
  }) => {
    await page.goto("/defence/protections")
    await page.getByRole("button", { name: "Add protection" }).first().click()
    const addDialog = dialog(page, "Add active protection")
    await expect(addDialog).toBeVisible()

    // Office has only gateway-1 with defense: true.
    await addDialog.getByLabel("Realm").selectOption("office")
    const nodeSelect = addDialog.locator("#dp-node")
    await expect(nodeSelect.locator("option")).toHaveText(["gateway-1"])

    // Redirect honeypot options also require defense: true, so office shows none other.
    await addDialog.getByLabel("Mechanism").selectOption("redirect")
    await expect(addDialog.locator("#dp-honeypot option")).toHaveText([
      "No other defence node in realm",
    ])

    // Lab has no defence nodes at all: tarpit shows placeholder and refuses submit.
    await addDialog.getByLabel("Mechanism").selectOption("tarpit")
    await addDialog.getByLabel("Realm").selectOption("lab")
    await expect(nodeSelect.locator("option")).toHaveText(["No defence nodes in this realm"])
    await addDialog.getByRole("button", { name: "Add protection" }).click()
    await expect(addDialog.getByRole("alert")).toContainText(
      "Commission a node with the defence capability in this realm first.",
    )

    // Canary keeps realm-wide option selectable when realm has no defence nodes.
    await addDialog.getByLabel("Mechanism").selectOption("canary")
    await expect(nodeSelect.locator("option")).toHaveText(["All nodes in realm"])

    // Protections node filter dropdown keeps non-defence nodes filterable so Host defence
    // and CLI-published rules remain reachable, and ?node= deep links are preserved.
    await page.keyboard.press("Escape")
    const filterOptions = await page
      .getByRole("combobox", { name: "Filter by node" })
      .locator("option")
      .allTextContents()
    expect(filterOptions).toContain("gateway-1")
    expect(filterOptions).toContain("uplink-1")
    expect(filterOptions).toContain("rugged-02")
    expect(filterOptions).toContain("ws-ops-01")
    expect(filterOptions).toContain("ws-ops-02")
    expect(filterOptions).toContain("ws-ops-03")
    expect(filterOptions).toContain("ws-ops-04")

    await page.goto("/defence/protections?node=n-ws-ops-02")
    await expect(page).toHaveURL(/[?&]node=n-ws-ops-02\b/)
    await expect(page.getByRole("combobox", { name: "Filter by node" })).toHaveValue("n-ws-ops-02")
  })

  test("commissioning network nodes with Defence sensor or Storage node updates Defence and cached Data views immediately", async ({
    page,
  }) => {
    test.skip(isMobile(page), "uses desktop sidebar rail to preserve React Query cache")

    const commissionFromNetwork = async (
      realmName: string,
      nodeName: string,
      opts: { defense?: boolean; dataNode?: boolean },
    ) => {
      await openPage(page, "Network", "Nodes")
      await page.getByRole("button", { name: "Commission node" }).click()
      const form = dialog(page, "Commission node")
      await form.getByRole("radio", { name: new RegExp(`^${realmName}`) }).check()
      await form.getByRole("button", { name: "Next" }).click()
      await form.getByLabel("Name", { exact: true }).fill(nodeName)
      await form.getByRole("button", { name: "Next" }).click()
      if (opts.defense) {
        await form.getByRole("checkbox", { name: "Defence sensor" }).click()
      }
      if (opts.dataNode) {
        await form.getByRole("checkbox", { name: "Storage node (PQC RAID)" }).click()
      }
      await form.getByRole("button", { name: "Next" }).click()
      const [created] = await Promise.all([
        page.waitForResponse((r) => r.url().endsWith("/nodes") && r.request().method() === "POST"),
        form.getByRole("button", { name: "Commission and sign" }).click(),
      ])
      expect(created.ok()).toBe(true)
      const manifest = dialog(page, `${nodeName} commissioned`)
      await expect(manifest).toBeVisible()
      await page.keyboard.press("Escape")
    }

    // 1. Prime /data, /data/buckets, and /data/audit caches first (staleTime = 60s)
    //    so we verify commission/revoke/delete only invalidate /data/cluster.
    await page.goto("/data")
    await expect(page.getByRole("heading", { level: 1, name: "Data", exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: /^Open ws-ops-01\b/ })).toBeVisible()
    await Promise.all([
      page.waitForResponse((r) => {
        const p = new URL(r.url()).pathname
        return p.startsWith("/api/guardian/") && p.includes("/data/buckets")
      }),
      openPage(page, "Data", "Buckets & policies"),
    ])
    await expect(page.getByRole("heading", { level: 1, name: "Buckets", exact: true })).toBeVisible()
    await Promise.all([
      page.waitForResponse((r) => {
        const p = new URL(r.url()).pathname
        return p.startsWith("/api/guardian/") && p.includes("/data/audit")
      }),
      openPage(page, "Data", "Activity"),
    ])
    await expect(page.getByRole("heading", { level: 1, name: "Activity", exact: true })).toBeVisible()

    const watchDataGets = () => {
      const seen: string[] = []
      const listener = (req: { url(): string; method(): string }) => {
        if (req.method() !== "GET") return
        const p = new URL(req.url()).pathname
        if (p.startsWith("/api/guardian/") && p.includes("/data/")) seen.push(p)
      }
      page.on("request", listener)
      return () => {
        page.off("request", listener)
        return seen
      }
    }

    // 2. Commission a node WITH Defence sensor in lab and one WITHOUT.
    await commissionFromNetwork("lab", "lab-sensor-01", { defense: true })
    await commissionFromNetwork("lab", "lab-plain-01", {})

    // 3. Commission a node WITH Storage node (PQC RAID) in office.
    await commissionFromNetwork("office", "store-net-01", { dataNode: true })

    // 4. Returning to /data, /data/buckets, and /data/audit within staleTime:
    //    only /data/cluster refetches (and /data shows store-net-01); buckets and audit stay cached.
    const stopCommissionWatch = watchDataGets()
    await Promise.all([
      page.waitForResponse((r) => {
        const p = new URL(r.url()).pathname
        return p.startsWith("/api/guardian/") && p.endsWith("/data/cluster")
      }),
      openPage(page, "Data", "Overview"),
    ])
    await expect(page.getByRole("button", { name: /^Open store-net-01\b/ })).toBeVisible()
    await openPage(page, "Data", "Buckets & policies")
    await expect(page.getByRole("heading", { level: 1, name: "Buckets", exact: true })).toBeVisible()
    await page.waitForLoadState("networkidle")
    await openPage(page, "Data", "Activity")
    await expect(page.getByRole("heading", { level: 1, name: "Activity", exact: true })).toBeVisible()
    await page.waitForLoadState("networkidle")
    const commissionGets = stopCommissionWatch()
    expect(commissionGets.some((p) => p.endsWith("/data/cluster"))).toBe(true)
    expect(commissionGets.some((p) => p.includes("/data/buckets"))).toBe(false)
    expect(commissionGets.some((p) => p.includes("/data/audit"))).toBe(false)

    // NodeSheet on /network/nodes shows the Storage node badge for store-net-01.
    await openPage(page, "Network", "Nodes")
    await page.getByRole("button", { name: /^Open store-net-01\b/ }).click()
    const storeSheet = page.locator("[data-slot=sheet-content]")
    await expect(storeSheet.getByText("Storage node", { exact: true })).toBeVisible()
    await page.keyboard.press("Escape")

    // Revoking store-net-01 invalidates /data/cluster (not buckets/audit) and updates /data.
    await page.getByRole("button", { name: /^Open store-net-01\b/ }).click()
    await storeSheet.getByRole("button", { name: "Revoke" }).click()
    const revokeConfirm = dialog(page, "Revoke store-net-01?")
    await revokeConfirm.getByLabel(/to confirm/).fill("store-net-01")
    const [revoked] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === "DELETE" && r.url().includes("/nodes/")),
      revokeConfirm.getByRole("button", { name: "Revoke node" }).click(),
    ])
    expect(revoked.ok()).toBe(true)
    await expect(revokeConfirm).toBeHidden()
    await expect(storeSheet.getByText("Revoked", { exact: true })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(storeSheet).toBeHidden()
    const stopRevokeWatch = watchDataGets()
    await Promise.all([
      page.waitForResponse((r) => {
        const p = new URL(r.url()).pathname
        return p.startsWith("/api/guardian/") && p.endsWith("/data/cluster")
      }),
      openPage(page, "Data", "Overview"),
    ])
    await expect(page.getByRole("button", { name: /^Open store-net-01\b/ })).toHaveCount(0)
    await openPage(page, "Data", "Buckets & policies")
    await expect(page.getByRole("heading", { level: 1, name: "Buckets", exact: true })).toBeVisible()
    await page.waitForLoadState("networkidle")
    await openPage(page, "Data", "Activity")
    await expect(page.getByRole("heading", { level: 1, name: "Activity", exact: true })).toBeVisible()
    await page.waitForLoadState("networkidle")
    const revokeGets = stopRevokeWatch()
    expect(revokeGets.some((p) => p.endsWith("/data/cluster"))).toBe(true)
    expect(revokeGets.some((p) => p.includes("/data/buckets"))).toBe(false)
    expect(revokeGets.some((p) => p.includes("/data/audit"))).toBe(false)

    // Permanently deleting store-net-01 invalidates /data/cluster and /data/audit (not buckets).
    await openPage(page, "Network", "Nodes")
    await page.getByRole("tab", { name: /^Revoked/ }).click()
    await page.getByRole("button", { name: /^Open store-net-01\b/ }).click()
    const revokedStoreSheet = page.locator("[data-slot=sheet-content]")
    await revokedStoreSheet.getByRole("button", { name: "Delete node" }).click()
    const deleteConfirm = dialog(page, "Delete store-net-01?")
    await deleteConfirm.getByLabel(/to confirm/).fill("store-net-01")
    const [deleted] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === "DELETE" && r.url().endsWith("/permanent")),
      deleteConfirm.getByRole("button", { name: "Delete node" }).click(),
    ])
    expect(deleted.ok()).toBe(true)
    await expect(deleteConfirm).toBeHidden()
    await expect(revokedStoreSheet).toBeHidden()
    const stopDeleteWatch = watchDataGets()
    await Promise.all([
      page.waitForResponse((r) => {
        const p = new URL(r.url()).pathname
        return p.startsWith("/api/guardian/") && p.endsWith("/data/cluster")
      }),
      openPage(page, "Data", "Overview"),
    ])
    await expect(page.getByRole("heading", { level: 1, name: "Data", exact: true })).toBeVisible()
    await openPage(page, "Data", "Buckets & policies")
    await expect(page.getByRole("heading", { level: 1, name: "Buckets", exact: true })).toBeVisible()
    await page.waitForLoadState("networkidle")
    await Promise.all([
      page.waitForResponse((r) => {
        const p = new URL(r.url()).pathname
        return p.startsWith("/api/guardian/") && p.includes("/data/audit")
      }),
      openPage(page, "Data", "Activity"),
    ])
    await expect(page.getByRole("heading", { level: 1, name: "Activity", exact: true })).toBeVisible()
    const deleteGets = stopDeleteWatch()
    expect(deleteGets.some((p) => p.endsWith("/data/cluster"))).toBe(true)
    expect(deleteGets.some((p) => p.includes("/data/buckets"))).toBe(false)
    expect(deleteGets.some((p) => p.includes("/data/audit"))).toBe(true)

    // 5. /defence and /defence/nodes immediately include lab-sensor-01 and exclude lab-plain-01.
    await openPage(page, "Defence", "Overview")
    const defList = page.getByRole("list", { name: "Defence nodes" })
    await expect(defList.getByRole("button", { name: /lab-sensor-01/ })).toBeVisible()
    await expect(defList.getByRole("button", { name: /lab-plain-01/ })).toHaveCount(0)

    await openPage(page, "Defence", "Defence nodes")
    await expect(page.getByRole("button", { name: /lab-sensor-01/ }).first()).toBeVisible()
    await expect(page.getByRole("button", { name: /lab-plain-01/ })).toHaveCount(0)

    // 6. Add active protection in lab only offers lab-sensor-01.
    await openPage(page, "Defence", "Protections")
    await expect(page.getByRole("heading", { level: 1, name: "Protections", exact: true })).toBeVisible()
    await page.getByRole("button", { name: "Add protection" }).first().click()
    const addDialog = dialog(page, "Add active protection")
    await addDialog.getByLabel("Realm").selectOption("lab")
    await expect(addDialog.locator("#dp-node option")).toHaveText(["lab-sensor-01"])
  })
})
