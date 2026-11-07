import type { Page } from "@playwright/test"

import { asRole, dialog, expect, isMobile, nodeSheet, openPage, rail, tabBar, test } from "./fixtures"

/**
 * The PQC inventory over the fixture fleet. office's machines see 31 service
 * pairs in 7 days: 5 at critical risk, 11 high, 1 medium, 12 quantum-safe and 2
 * not assessed; servers block 9 and clients 6. ws-ops-04 was commissioned
 * without the observer, ws-ops-03 has sent nothing, and lab has no record yet.
 */

/** "Showing 1–10 of 11": how many rows the filters leave, whichever page is shown. */
const showing = (page: Page, n: number) => page.getByText(new RegExp(`^Showing \\d+–\\d+ of ${n}$`))

/** Picks a risk, as the viewport offers it: the segmented filter, or a phone's select. */
async function pickRisk(page: Page, label: string, value: string) {
  if (isMobile(page)) await page.getByRole("combobox", { name: "Risk" }).selectOption(value)
  else await page.getByRole("tablist", { name: "Filter by risk" }).getByRole("tab", { name: new RegExp(`^${label} \\d+$`) }).click()
}

const openPair = (page: Page, service: string) =>
  page.getByRole("button", { name: new RegExp(`^Open ${service.replaceAll(".", "\\.")}\\b`) }).first().click()

test.describe("overview", () => {
  test("coverage first, then readiness, the mix, what to fix, and what changed", async ({ page }) => {
    await page.goto("/discover/inventory")
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible()
    await expect(page.getByLabel("Realm")).toHaveValue("office")
    await expect(page.getByText("Observing on 4 of 6 machines")).toBeVisible()
    await expect(page.getByRole("link", { name: "1 not observing, 1 silent" })).toBeVisible()

    await expect(page.getByText("12 of 31 service pairs")).toBeVisible()
    for (const name of ["Critical risk 5 16%", "High risk 11 35%", "Medium risk 1 3%", "Quantum-safe 12 39%", "Not assessed 2 6%"])
      await expect(page.getByRole("link", { name, exact: true })).toBeVisible()

    await expect(page.getByRole("link", { name: "View all 9" })).toBeVisible()
    await expect(page.getByRole("link", { name: "View all 6" })).toBeVisible()
    await expect(page.getByText("Server ready").filter({ visible: true }).first()).toBeVisible()

    // Changes: never "fixed", only no longer seen.
    for (const word of ["Became quantum-safe", "Regressed: now at risk", "No longer observed"])
      await expect(page.getByText(word, { exact: true }).first()).toBeVisible()
    await expect(page.getByText(/fixed/i)).toHaveCount(0)
    // A line of years on a wide screen, a list on a phone: the same three dates either way.
    await expect(page.getByText(/TLS 1\.3 required/).filter({ visible: true })).toHaveCount(1)
  })

  test("a figure leads to its pairs, and back returns to the overview", async ({ page }) => {
    await page.goto("/discover/inventory")
    await page.getByRole("link", { name: "Critical risk 5 16%", exact: true }).click()
    await expect(page).toHaveURL(/\/discover\/inventory\?tab=services&realm=office&risk=critical$/)
    await expect(showing(page, 5)).toBeVisible()
    await page.goBack()
    await expect(page.getByText("Observing on 4 of 6 machines")).toBeVisible()

    await page.getByRole("link", { name: "At risk · server side", exact: true }).click()
    await expect(page).toHaveURL(/blocker=server/)
    await expect(page.getByRole("combobox", { name: "Blocker" })).toHaveValue("server")
    await expect(showing(page, 9)).toBeVisible()
  })

  test("a top risk opens its pair", async ({ page }) => {
    await page.goto("/discover/inventory")
    await openPair(page, "10.20.0.9:6514")
    const sheet = dialog(page, "10.20.0.9:6514")
    await expect(sheet).toContainText("Critical risk")
    await expect(sheet).toContainText("RSA key transport, no forward secrecy.")
  })
})

test.describe("services", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/discover/inventory?tab=services")
  })

  test("every pair, filtered by risk, blocker, protocol, search and source", async ({ page }) => {
    await expect(showing(page, 31)).toBeVisible()
    await pickRisk(page, "High", "high")
    await expect(showing(page, 11)).toBeVisible()
    await pickRisk(page, "All", "all")

    const blocker = page.getByRole("combobox", { name: "Blocker" })
    await expect(blocker.locator("option", { hasText: "server (9)" })).toBeAttached()
    await blocker.selectOption("client")
    await expect(showing(page, 6)).toBeVisible()
    await blocker.selectOption("any")

    await page.getByRole("combobox", { name: "Protocol" }).selectOption("SSH 2")
    await expect(showing(page, 3)).toBeVisible()
    await page.getByRole("combobox", { name: "Protocol" }).selectOption("all")

    await page.getByRole("searchbox", { name: "Search services" }).fill("psql")
    await expect(showing(page, 1)).toBeVisible()
    await page.getByRole("searchbox", { name: "Search services" }).fill("")

    // The source is asked of the API: only the pairs between managed machines.
    const source = page.getByRole("combobox", { name: "Source" })
    await expect(source.locator("option", { hasText: "Overlay (2)" })).toBeAttached()
    await source.selectOption("overlay")
    await expect(showing(page, 2)).toBeVisible()
    await expect(page).toHaveURL(/source=overlay/)
  })

  test("a policy changes which groups pass, never the rows", async ({ page }) => {
    await page.getByRole("combobox", { name: "Policy" }).selectOption("cnsa")
    await expect(showing(page, 31)).toBeVisible()
    // CNSA 2.0 wants ML-KEM-1024: only vault's SecP384r1MLKEM1024 still passes.
    await pickRisk(page, "Quantum-safe", "safe")
    await expect(showing(page, 1)).toBeVisible()
    await expect(page.getByRole("button", { name: /^Open vault\.office\.example\.gov:8200/ })).toBeVisible()
  })

  test("a filter that leaves nothing says so and clears", async ({ page }) => {
    await page.getByRole("searchbox", { name: "Search services" }).fill("nothing-like-this")
    await expect(page.getByText("No service matches.")).toBeVisible()
    await page.getByRole("button", { name: "Clear filters" }).click()
    await expect(showing(page, 31)).toBeVisible()
  })

  test("the sheet: why, who must change, the evidence, and the machines that saw it", async ({ page }) => {
    await openPair(page, "10.20.0.12:5432")
    const sheet = dialog(page, "10.20.0.12:5432")
    await expect(sheet).toBeVisible()
    await expect(sheet.getByText("High risk", { exact: true })).toBeVisible()
    await expect(sheet).toContainText("psql on 2 machines · host network · Blocker: Server")
    await expect(sheet).toContainText("Classical key exchange: harvest now, decrypt later.")
    await expect(sheet).toContainText("The client offered ML-KEM-768; the server chose x25519. The server must change.")
    await expect(sheet.getByText("certain", { exact: true })).toBeVisible()
    await expect(sheet).toContainText("X25519MLKEM768, x25519")
    await expect(sheet).toContainText("Not visible: TLS 1.3 encrypts the certificate")
    await expect(sheet).toContainText("Seen")

    // A machine that saw it opens its own sheet.
    await sheet.getByRole("button", { name: "ws-ops-01", exact: true }).click()
    await expect(nodeSheet(page, "ws-ops-01")).toBeVisible()
  })

  test("a pair the client holds back says the client must change", async ({ page }) => {
    // The registry also agrees ML-KEM with curl: node is the one holding it back.
    await page.getByRole("searchbox", { name: "Search services" }).fill("node")
    await expect(showing(page, 1)).toBeVisible()
    await openPair(page, "registry.npmjs.org:443")
    const sheet = dialog(page, "registry.npmjs.org:443")
    await expect(sheet).toContainText("Blocker: Client")
    await expect(sheet).toContainText("node offered no post-quantum group. The client must change")
  })

  test("the exports download the inventory as filtered", async ({ page }) => {
    await page.getByRole("combobox", { name: "Policy" }).selectOption("cnsa")
    await page.getByRole("button", { name: "Export" }).click()
    const cbom = page.getByRole("menuitem", { name: /CycloneDX CBOM/ })
    const csv = page.getByRole("menuitem", { name: /Inventory \(CSV, M-23-02 columns\)/ })
    await expect(page.getByRole("menu")).toContainText("office · 7 days · CNSA 2.0")
    await expect(cbom).toHaveAttribute("href", "/api/guardian/realms/office/inventory/cbom?window=7d&source=all&policy=cnsa")
    await expect(csv).toHaveAttribute("href", "/api/guardian/realms/office/inventory/csv?window=7d&source=all&policy=cnsa")

    const [download] = await Promise.all([page.waitForEvent("download"), cbom.click()])
    expect(download.suggestedFilename()).toBe("pqc-office-2026-09-23-cbom.json")

    // What the BFF hands the browser: the API's type and name.
    const bom = await page.request.get("/api/guardian/realms/office/inventory/cbom?window=7d&source=all&policy=cnsa")
    expect(bom.headers()["content-type"]).toContain("application/vnd.cyclonedx+json")
    expect(bom.headers()["content-disposition"]).toBe('attachment; filename="pqc-office-2026-09-23-cbom.json"')
    expect(await bom.json()).toMatchObject({ bomFormat: "CycloneDX", specVersion: "1.6" })
    const lines = (await (await page.request.get("/api/guardian/realms/office/inventory/csv?window=7d&source=all&policy=nist")).text()).trim().split("\r\n")
    expect(lines[0]).toBe("System,Service,Port,Protocol,TLS version,Application,Key exchange,Group,Risk,Reason,Blocker,First seen,Last seen")
    expect(lines).toHaveLength(32)
    expect(lines.find((l) => l.includes(",psql,"))).toContain(",High risk,")
  })
})

test.describe("machines", () => {
  test("who observes, who was never asked, and who has been silent", async ({ page }) => {
    await page.goto("/discover/inventory?tab=machines")
    const coverage = page.getByRole("tablist", { name: "Filter by coverage" })
    await expect(coverage.getByRole("tab", { name: "Observing 4" })).toBeVisible()
    await coverage.getByRole("tab", { name: "Not observing 1" }).click()
    await expect(page.getByRole("button", { name: /^Open ws-ops-04/ })).toBeVisible()
    // With --export naming the collector, or a machine commissioned without it sends nothing.
    await expect(page.getByText("sudo conflux up --observe --export guardian.example.gov:443").filter({ visible: true })).toHaveCount(1)
    await expect(page.getByRole("button", { name: "Copy the command" })).toHaveCount(1)
    await coverage.getByRole("tab", { name: "Silent 1" }).click()
    await expect(page.getByRole("button", { name: /^Open ws-ops-03/ })).toBeVisible()

    await coverage.getByRole("tab", { name: "All 6" }).click()
    await page.getByRole("button", { name: /^Open gateway-1/ }).click()
    await expect(nodeSheet(page, "gateway-1")).toBeVisible()
  })

  test("the coverage strip's link opens them", async ({ page }) => {
    await page.goto("/discover/inventory")
    await page.getByRole("link", { name: "1 not observing, 1 silent" }).click()
    await expect(page).toHaveURL(/tab=machines/)
    await expect(page.getByRole("tablist", { name: "Filter by coverage" })).toBeVisible()
  })
})

test("a realm nothing has been seen in says how to start, and never 0 at risk", async ({ page }) => {
  await page.goto("/discover/inventory?realm=lab")
  await expect(page.getByText("Nothing assessed yet")).toBeVisible()
  await expect(page.getByText("Observing on 0 of 3 machines")).toBeVisible()
  await expect(page.getByText(/0 at risk/)).toHaveCount(0)
  await expect(page.getByText("Critical risk")).toHaveCount(0)
  await expect(page.getByText("sudo conflux up --observe --export guardian.example.gov:443")).toBeVisible()
  await page.getByRole("link", { name: "Open Machines" }).click()
  await expect(page.getByRole("button", { name: /^Open bench-3/ })).toBeVisible()
})

test("a window and a realm are asked of the API", async ({ page }) => {
  await page.goto("/discover/inventory?tab=services")
  await page.getByRole("tablist", { name: "Window" }).getByRole("tab", { name: "24h" }).click()
  // 10.20.0.32:443 was last seen five days ago.
  await expect(showing(page, 30)).toBeVisible()
  await page.getByLabel("Realm").selectOption("g")
  await expect(showing(page, 5)).toBeVisible()
  await expect(page).toHaveURL(/realm=g/)
})

test.describe("roles", () => {
  test("auditors and up find it under Discover and in the jump list", async ({ page }) => {
    await asRole(page, "auditor")
    await page.goto("/overview")
    await openPage(page, "Discover", "Inventory")
    await expect(page).toHaveURL(/\/discover\/inventory$/)
    await expect(page.getByText("Observing on 4 of 6 machines")).toBeVisible()
    if (isMobile(page)) return
    await page.keyboard.press("Control+k")
    const palette = dialog(page, "Search or jump to")
    await palette.getByRole("combobox").fill("inventory")
    await expect(palette.getByRole("option", { name: "Inventory", exact: true })).toBeVisible()
  })

  test("a user sees no Discover, and the page asks nothing", async ({ page }) => {
    await asRole(page, "user")
    const asked: string[] = []
    page.on("request", (r) => {
      if (r.url().includes("/inventory") && r.url().includes("/api/guardian/")) asked.push(r.url())
    })
    await page.goto("/overview")
    // Discover is an auditor's product: a user's rail and tab bar leave it out.
    const products = isMobile(page) ? tabBar(page) : rail(page)
    await expect(products.getByRole("link", { name: "Protect", exact: true })).toBeVisible()
    await expect(products.getByRole("link", { name: "Discover", exact: true })).toHaveCount(0)

    await page.goto("/discover/inventory")
    await expect(page.getByText("The PQC inventory needs guardian-auditor")).toBeVisible()
    await expect(page.getByRole("tablist", { name: "View" })).toHaveCount(0)
    expect(asked).toEqual([])
  })
})
