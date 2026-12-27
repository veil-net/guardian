import { FIXTURE_NOW } from "@/lib/guardian/format"
import { capabilitiesAs, dialog, expect, isMobile, test } from "./fixtures"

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

    await page.goto("/defence/nodes")
    await expect(page.getByRole("heading", { level: 1, name: "Defence nodes" })).toBeVisible()
    await page.getByRole("button", { name: /gateway-1/ }).first().click()
    const sheet = page.locator("[data-slot=sheet-content]")
    await expect(sheet).toBeVisible()
    await expect(sheet.getByRole("tab", { name: "Config" })).toBeVisible()
    await expect(sheet.getByRole("tab", { name: /^Caught/ })).toBeVisible()
    await expect(sheet.getByRole("tab", { name: "Setup & CLI" })).toBeVisible()
    await page.keyboard.press("Escape")

    await page.goto("/defence/protections")
    await expect(page.getByRole("heading", { level: 1, name: "Protections" })).toBeVisible()
    await expect(page.getByRole("tab", { name: /^Active defence/ })).toHaveAttribute("aria-selected", "true")
    await expect(page.getByRole("tab", { name: /^Host defence/ })).toBeVisible()
    const list = isMobile(page) ? page.getByRole("list", { name: "Active defence policies" }) : page.locator("table")
    await expect(list.getByText("SSH slow-trickle tarpit")).toBeVisible()
    // Active defence tab shows overlay CLI policies and excludes local host-defence bindings.
    await expect(list.getByRole("button", { name: /cli-freeze-ws-ops-02/ })).toBeVisible()
    await expect(list.getByText("cli-rdp-decoy")).toHaveCount(0)
    await expect(list.getByRole("button", { name: /Delete.*cli-freeze-ws-ops-02/ })).toHaveCount(0)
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
    await list.getByRole("button", { name: /cli-freeze-ws-ops-02/ }).first().click()
    const overlayDetail = page.locator("[data-slot=sheet-content]")
    await expect(overlayDetail).toBeVisible()
    await expect(overlayDetail).toContainText("Active defence policy")
    await expect(overlayDetail).toContainText("conflux active-defense -kind freeze-egress")
    await expect(overlayDetail).toContainText("conflux active-defense -delete -kind freeze-egress -suspect")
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
    await expect(hostList.getByText("cli-freeze-ws-ops-02")).toHaveCount(0)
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
})
