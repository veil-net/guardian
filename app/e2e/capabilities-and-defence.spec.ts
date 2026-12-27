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
    const list = isMobile(page) ? page.getByRole("list", { name: "Protections" }) : page.locator("table")
    await expect(list.getByText("SSH slow-trickle tarpit")).toBeVisible()
    // Persistent protections have no Extend +1h button or TTL countdown.
    await expect(page.getByRole("button", { name: "Extend +1h" })).toHaveCount(0)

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

    // CLI-discovered bindings (both host-defense and overlay active-defense) appear with Node CLI badge and exact CLI commands.
    if (!isMobile(page)) {
      const cliRow = list.locator("tr", { hasText: "cli-rdp-decoy" })
      await expect(cliRow).toBeVisible()
      await expect(cliRow).toContainText("Node CLI")
      await cliRow.click()
      const detail = page.locator("[data-slot=sheet-content]")
      await expect(detail).toBeVisible()
      await expect(detail).toContainText("conflux host-defense")
      await expect(detail).toContainText("cli-rdp-decoy")
      await page.keyboard.press("Escape")

      const overlayRow = list.locator("tr", { hasText: "cli-freeze-ws-ops-02" })
      await expect(overlayRow).toBeVisible()
      await expect(overlayRow).toContainText("Node CLI")
      await overlayRow.click()
      const overlayDetail = page.locator("[data-slot=sheet-content]")
      await expect(overlayDetail).toBeVisible()
      await expect(overlayDetail).toContainText("conflux active-defense -kind freeze-egress")
      await expect(overlayDetail).toContainText("conflux active-defense -delete -kind freeze-egress -suspect")
      await page.keyboard.press("Escape")
    }

    // Delete stops & removes a Guardian-managed protection with confirmation.
    const del = page.waitForResponse((r) => r.url().includes("/policies/") && r.request().method() === "DELETE")
    await list.getByRole("button", { name: "Delete Tarpit — SSH-2.0-Timed" }).click()
    const confirm = dialog(page, "Delete protection")
    await expect(confirm).toBeVisible()
    await confirm.getByRole("button", { name: "Delete protection" }).click()
    expect((await del).ok()).toBe(true)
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
