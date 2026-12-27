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
    await expect(page.getByText("SSH slow-trickle tarpit")).toBeVisible()
    const extend = page.waitForResponse((r) => r.url().includes("/policies/") && r.url().endsWith("/extend") && r.request().method() === "POST")
    await page.getByRole("button", { name: "Extend +1h" }).first().click()
    expect((await extend).ok()).toBe(true)
  })

  test("split MCP agent pages show 4-step deployment guides with zero tool lists or raw capability names", async ({ page }) => {
    await page.goto("/discover/agent")
    await expect(page.getByRole("heading", { level: 1, name: "PQC Agent" })).toBeVisible()
    await expect(page.getByText("Deploy the PQC Migration Agent")).toBeVisible()
    await expect(page.locator("ol[aria-label='Deployment steps'] li")).toHaveCount(4)
    await expect(page.locator("body")).not.toContainText("CAPABILITY_")
    await expect(page.locator("body")).not.toContainText(/tools offered|available tools/i)

    await page.goto("/defence/agent?tab=setup")
    await expect(page.getByRole("heading", { level: 1, name: "Intrusion Agent" })).toBeVisible()
    await expect(page.getByText("Deploy the Intrusion Detection Agent")).toBeVisible()
    await expect(page.locator("ol[aria-label='Deployment steps'] li")).toHaveCount(4)
    await expect(page.locator("body")).not.toContainText("CAPABILITY_")
    await expect(page.locator("body")).not.toContainText(/tools offered|available tools/i)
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
