import type { Page } from "@playwright/test"

import { asRole, dialog, discoverScope, expect, expectRealm, isMobile, nodeSheet, openPage, rail, tableRows, tabBar, test } from "./fixtures"

/**
 * The PQC inventory over the fixture fleet. office's nodes see 31 service
 * pairs in 7 days: 4 at critical risk, 11 high, 1 medium, 12 quantum-safe, 2
 * not assessed and 1 with no cryptography; servers block 9 and clients 6, and
 * 2 of those clients reach a server already quantum-safe. ws-ops-04 was
 * commissioned without the observer, ws-ops-03 has sent nothing, and lab has
 * no record yet. Every realm holds 44.
 */

/** "Showing 1–10 of 11": how many rows the filters leave, whichever page is shown. */
const showing = (page: Page, n: number) => page.getByText(new RegExp(`^Showing \\d+–\\d+ of ${n}$`))

/** A label as a pattern matches it literally: "Server ready (update client)". */
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * A facet's choice, as the viewport offers it: beside the table on a wide
 * screen, in the Filters sheet on a phone. Its name is its words and its count.
 */
async function choice(page: Page, label: string) {
  if (isMobile(page)) {
    // Open, the sheet is modal: the page behind it, its Filters button too, is out of reach until it closes.
    if (!(await dialog(page, "Filters").isVisible())) await page.getByRole("button", { name: /^Filters/ }).click()
    await expect(dialog(page, "Filters")).toBeVisible()
  }
  return page.getByRole("checkbox", { name: new RegExp(`^${escapeRegExp(label)} \\d+$`) })
}

/**
 * Ticks or clears a choice. Its state is the address's, which follows the
 * click a moment later: so a click, then the state, rather than `check()`. A
 * phone's sheet then closes on the count it leaves, back to the table.
 */
async function pick(page: Page, label: string, on = true) {
  const box = await choice(page, label)
  await box.click()
  if (on) await expect(box).toBeChecked()
  else await expect(box).not.toBeChecked()
  if (isMobile(page)) {
    await dialog(page, "Filters").getByRole("button", { name: /^Show \d+ connections?$/ }).click()
    await expect(dialog(page, "Filters")).toHaveCount(0)
  }
}

const openPair = (page: Page, service: string) =>
  page.getByRole("button", { name: new RegExp(`^Open ${service.replaceAll(".", "\\.")}\\b`) }).first().click()

const search = (page: Page) => page.getByRole("searchbox", { name: "Search connections" })

/** The connections shown: the table's rows on a wide screen, the list's cards on a phone. */
const shown = (page: Page) => (isMobile(page) ? page.getByRole("list", { name: "Connections" }) : page.locator("table tbody"))

test.describe("connections", () => {
  // office, as the address names it: the top bar's realm scope opens there.
  test.beforeEach(async ({ page }) => {
    await page.goto("/discover/inventory?realm=office")
  })

  test("every pair, narrowed by risk, remediation, protocol, search and network", async ({ page }) => {
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible()
    await expectRealm(page, "office")
    await expect(page.getByText("4 of 6 nodes reporting")).toBeVisible()
    await expect(page.getByRole("tablist", { name: "View" }).getByRole("tab", { name: "Connections 31" })).toHaveAttribute("aria-selected", "true")
    await expect(showing(page, 31)).toBeVisible()

    await pick(page, "High")
    await expect(showing(page, 11)).toBeVisible()
    await expect(page).toHaveURL(/risk=high/)
    await pick(page, "High", false)

    await expect(await choice(page, "Server")).toHaveAccessibleName("Server 9")
    await pick(page, "Client")
    await expect(showing(page, 6)).toBeVisible()
    await pick(page, "Server ready (update client)")
    // Within the client-blocked: the ones whose server is ready are among them.
    await expect(showing(page, 6)).toBeVisible()
    await pick(page, "Client", false)
    await expect(showing(page, 2)).toBeVisible()
    await pick(page, "Server ready (update client)", false)

    await pick(page, "SSH")
    await expect(showing(page, 3)).toBeVisible()
    await pick(page, "SSH", false)

    await search(page).fill("psql")
    await expect(showing(page, 1)).toBeVisible()
    await search(page).fill("")

    // The network is asked of the API: only the pairs between nodes on the overlay.
    await expect(await choice(page, "Overlay")).toHaveAccessibleName("Overlay 2")
    await pick(page, "Overlay")
    await expect(showing(page, 2)).toBeVisible()
    await expect(page).toHaveURL(/source=overlay/)
  })

  test("each filter is a chip that removes it, and Clear filters clears them all", async ({ page }) => {
    await pick(page, "Critical")
    await pick(page, "High")
    await expect(showing(page, 15)).toBeVisible()
    await expect(page.getByText("Risk: Critical, High")).toBeVisible()
    await page.getByRole("button", { name: "Remove the risk filter" }).click()
    await expect(showing(page, 31)).toBeVisible()

    await pick(page, "Critical")
    await search(page).fill("nothing-like-this")
    await expect(page.getByText("No connection matches.")).toBeVisible()
    await page.getByRole("button", { name: "Clear filters" }).click()
    await expect(showing(page, 31)).toBeVisible()
    await expect(search(page)).toHaveValue("")
  })

  test("a policy changes which groups pass, never the rows", async ({ page }) => {
    await discoverScope(page, { policy: "CNSA 2.0" })
    await expect(showing(page, 31)).toBeVisible()
    // CNSA 2.0 wants ML-KEM-1024: only vault's SecP384r1MLKEM1024 still passes.
    await pick(page, "Quantum-safe")
    await expect(showing(page, 1)).toBeVisible()
    await expect(page.getByRole("button", { name: /^Open vault\.office\.example\.gov:8200/ })).toBeVisible()
  })

  test("the finding: which side must change and why, its facts, the evidence, and the nodes that observed it", async ({ page }) => {
    await search(page).fill("psql")
    await openPair(page, "10.20.0.12:5432")
    const sheet = dialog(page, "10.20.0.12:5432")
    await expect(sheet).toBeVisible()
    await expect(sheet.getByText("Service pair · office")).toBeVisible()
    // Its risk as the dot and the word, then what was seen, in a line under its name.
    await expect(sheet.getByText("High risk", { exact: true })).toBeVisible()
    await expect(sheet.getByText("psql on 2 nodes", { exact: true })).toBeVisible()
    await expect(sheet.getByText("TLS 1.3 · PostgreSQL · host network", { exact: true })).toBeVisible()
    const tabs = sheet.getByRole("tablist", { name: "Service pair" })
    await expect(tabs.getByRole("tab", { name: "Finding" })).toHaveAttribute("aria-selected", "true")
    // What the risk means, first.
    const finding = sheet.getByRole("region", { name: "Finding" })
    await expect(finding).toContainText("Classical key exchange: harvest now, decrypt later.")
    // Which side must change, how sure, why, the change, and its step in the plan.
    const remediation = sheet.getByRole("region", { name: "Remediation" })
    await expect(remediation.getByText("Server", { exact: true })).toBeVisible()
    await expect(remediation.getByText("Certain", { exact: true })).toBeVisible()
    await expect(remediation).toContainText("The client offered ML-KEM-768, but the server chose x25519, which is quantum-vulnerable.")
    await expect(remediation).toContainText("Enable hybrid key exchange on the server")
    await expect(remediation).toContainText("Step 9 of 15")
    await expect(remediation).toContainText("Harvest now, decrypt later")
    await expect(sheet.getByRole("link", { name: "Open plan step 9" })).toHaveAttribute("href", "/discover/plan?realm=office#step-9")
    await expect(sheet.getByRole("link", { name: "Pairs on 10.20.0.12" })).toHaveAttribute("href", "/discover/inventory?realm=office&q=10.20.0.12")
    // What the handshake agreed.
    await expect(sheet).toContainText("Not observable: TLS 1.3 encrypts the certificate")
    await expect(sheet.getByText("Observed", { exact: true })).toBeVisible()
    await expect(sheet).toContainText("NIST / OMB")
    // The evidence: each attribute the observer recorded, by its own name too.
    await tabs.getByRole("tab", { name: /^Evidence \d+$/ }).click()
    await expect(sheet).toContainText("X25519MLKEM768, x25519")
    await expect(sheet).toContainText("tls.key_share_groups")
    await tabs.getByRole("tab", { name: "Finding" }).click()

    // A node that observed it opens its own sheet.
    await expect(sheet.getByRole("heading", { name: "Observed by" })).toBeVisible()
    await sheet.getByRole("button", { name: "ws-ops-01", exact: true }).click()
    await expect(nodeSheet(page, "ws-ops-01")).toBeVisible()
  })

  test("a pair the client holds back says the client must change, and that the server is ready", async ({ page }) => {
    // The registry also agrees ML-KEM with curl: node is the one holding it back.
    await search(page).fill("node")
    await expect(showing(page, 1)).toBeVisible()
    // The row's badge, in the table and on a phone's card alike; the Remediation facet's "Server ready (update client)" is another thing.
    await expect(page.getByText("Server ready", { exact: true }).filter({ visible: true })).toHaveCount(1)
    await openPair(page, "registry.npmjs.org:443")
    const sheet = dialog(page, "registry.npmjs.org:443")
    const remediation = sheet.getByRole("region", { name: "Remediation" })
    await expect(remediation).toContainText("The client offered no post-quantum group, so the server chose x25519, which is quantum-vulnerable.")
    await expect(remediation.getByText("Client", { exact: true })).toBeVisible()
    await expect(remediation).toContainText("Yes · it already negotiates post-quantum with other clients")
  })

  test("the exports download the inventory as filtered", async ({ page }) => {
    await discoverScope(page, { policy: "CNSA 2.0" })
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
    expect(lines[0]).toBe("Nodes,Service,Port,Protocol,TLS version,Application,Key exchange,Group,Risk,Reason,Remediation,First seen,Last seen,Application protocol")
    expect(lines).toHaveLength(32)
    expect(lines.find((l) => l.includes(",psql,"))).toMatch(/,High risk,.*,postgres$/)
  })
})

/**
 * What anchor's observer names beyond a handshake, in field: a WireGuard
 * tunnel, whose key exchange no end can upgrade; SQL Server, which encrypts
 * inside its own packets where the observer does not read; and Modbus/TCP,
 * which carries no cryptography.
 */
test.describe("what the observer names", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/discover/inventory?realm=field")
  })

  test("a WireGuard tunnel cannot be upgraded, so it is replaced with VeilNet", async ({ page }) => {
    await expect(await choice(page, "WireGuard")).toHaveAccessibleName("WireGuard 1")
    await pick(page, "Replace")
    await expect(showing(page, 1)).toBeVisible()
    await expect(page).toHaveURL(/blocker=replace/)
    await openPair(page, "vpn.partner.example.net:51820")
    const sheet = dialog(page, "vpn.partner.example.net:51820")
    await expect(sheet.getByText("WireGuard · host network", { exact: true })).toBeVisible()
    const remediation = sheet.getByRole("region", { name: "Remediation" })
    await expect(remediation.getByText("Replace", { exact: true })).toBeVisible()
    await expect(remediation.getByText("Certain", { exact: true })).toBeVisible()
    await expect(remediation).toContainText("WireGuard derives its keys from x25519 alone and cannot negotiate anything else")
    // The change on its own line, never the same sentence twice.
    await expect(remediation.getByText("Move this tunnel to VeilNet", { exact: true })).toBeVisible()
    await expect(remediation).not.toContainText("post-quantum. Move")
    await expect(sheet).toContainText("Not observable: WireGuard seals both ends' keys")
  })

  test("the application protocol is named, and encryption the observer cannot read is said so", async ({ page }) => {
    await search(page).fill("SQL Server")
    await expect(showing(page, 1)).toBeVisible()
    await expect(page.getByText("not readable").filter({ visible: true })).toHaveCount(1)
    await openPair(page, "10.30.0.20:1433")
    const sheet = dialog(page, "10.30.0.20:1433")
    await expect(sheet.getByText("TCP · SQL Server · host network", { exact: true })).toBeVisible()
    const finding = sheet.getByRole("region", { name: "Finding" })
    await expect(finding).toContainText("Encryption the observer cannot read.")
    await expect(finding).toContainText("SQL Server encrypts with its own protocol, which the observer cannot read")
    await expect(finding).not.toContainText("by hand")
    await expect(sheet.getByRole("region", { name: "Remediation" })).toContainText("Check the server's encryption settings by hand")
    await expect(sheet).toContainText("Application protocol")
    await expect(sheet).not.toContainText("Accepts classical")
    await page.keyboard.press("Escape")

    // By its name or anchor's, whichever is searched.
    await search(page).fill("modbus")
    await expect(showing(page, 1)).toBeVisible()
    await expect(shown(page).getByText("Modbus/TCP")).toHaveCount(1)
  })

  test("the application and the application protocol each have their own column, and the protocol cell names the protocol alone @desktop", async ({ page }) => {
    await expect(page.getByRole("columnheader", { name: "Application", exact: true })).toBeVisible()
    await expect(page.getByRole("columnheader", { name: "Application protocol" })).toBeVisible()
    const modbus = tableRows(page).filter({ hasText: "10.30.0.60:502" })
    await expect(modbus.getByRole("cell").nth(1)).toHaveText("scada-hmi")
    await expect(modbus.getByRole("cell").nth(2)).toHaveText("TCP")
    await expect(modbus.getByRole("cell").nth(3)).toHaveText("Modbus/TCP")
    // Under the service, where it was seen, not what ran it.
    await expect(modbus.getByRole("cell").nth(0)).toContainText("host network")
    await expect(modbus.getByRole("cell").nth(0)).not.toContainText("scada-hmi")
    // Where anchor named none, a dash.
    await expect(tableRows(page).filter({ hasText: "vpn.partner.example.net:51820" }).getByRole("cell").nth(3)).toHaveText("—")
  })

  test("an application the observer could not name says so, and a long one is cut short in its column, whole on hover @desktop", async ({ page }) => {
    const long = "com.example.historian-collector-service-with-a-long-name"
    await page.route(/\/api\/guardian\/realms\/field\/inventory\?/, async (route) => {
      const response = await route.fetch()
      const body = await response.json()
      const services: { server: string; port: number; application: string | null }[] = body.services
      body.services = services.map((s) =>
        s.server === "10.30.0.60" && s.port === 502 ? { ...s, application: null } : s.application ? { ...s, application: s.application === "scada-hmi" ? s.application : long } : s
      )
      await route.fulfill({ response, json: body })
    })
    await page.reload()
    const modbus = tableRows(page).filter({ hasText: "10.30.0.60:502" }).getByRole("cell").nth(1)
    await expect(modbus).toHaveText("unidentified")
    const named = tableRows(page).getByRole("cell").filter({ hasText: long }).first()
    await expect(named).toHaveAttribute("title", long)
    expect(await named.evaluate((el) => el.scrollWidth > el.clientWidth), "cut short").toBe(true)
    expect(await named.evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/mono/i)
  })

  test("with the new columns a service's name is still whole, every heading is on one line, and the table fits its panel from 1920 @desktop", async ({ page }) => {
    await page.getByRole("combobox", { name: "Rows" }).selectOption("50")
    await expect(tableRows(page).filter({ hasText: "vpn.partner.example.net:51820" })).toBeVisible()
    // A name too long for the column goes on to the next line: none is cut short.
    const names = await tableRows(page).evaluateAll((rows) =>
      rows.flatMap((row) => {
        const name = row.querySelector("td button")
        if (!name) return []
        // Each part between a dot or the port's colon and the next is on one line: the name breaks there, not mid-word.
        const broken = [...name.childNodes].some((part) => {
          if (part.nodeType !== Node.TEXT_NODE) return false
          const range = document.createRange()
          range.selectNodeContents(part)
          return range.getClientRects().length > 1
        })
        return [{ name: name.textContent, cut: name.scrollWidth > name.clientWidth, broken, lines: Math.round(name.getBoundingClientRect().height / parseFloat(getComputedStyle(name).lineHeight)) }]
      })
    )
    expect(names.filter((n) => n.cut || n.broken)).toEqual([])
    // Some do need the second line here, or nothing above was put to the test.
    expect(names.some((n) => n.lines > 1)).toBe(true)
    // At 1440 the table scrolls sideways in its panel rather than squeeze the names; on a wider screen it fits.
    const table = page.getByRole("table")
    const over = () => table.evaluate((el) => el.getBoundingClientRect().width - (el.closest("[data-slot=card]")?.getBoundingClientRect().width ?? 0))
    // The panel's body, the nearest box round the table that scrolls, is moved sideways; the page is not.
    const moved = await table.evaluate((el) => {
      let box = el.parentElement
      while (box && !/auto|scroll/.test(getComputedStyle(box).overflowX)) box = box.parentElement
      if (!box) return { left: 0, page: scrollX }
      box.scrollLeft = 200
      return { left: box.scrollLeft, page: scrollX }
    })
    expect(moved.left, "the panel scrolls").toBeGreaterThan(0)
    expect(moved.page, "the page does not move").toBe(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), "nor is it wider than the window").toBe(true)
    await page.setViewportSize({ width: 1920, height: 1080 })
    await expect.poll(over).toBeLessThanOrEqual(0)
    await page.setViewportSize({ width: 1440, height: 900 })
    // Every heading on one line.
    const lines = await page.getByRole("columnheader").evaluateAll((heads) =>
      heads.map((el) => {
        const range = document.createRange()
        range.selectNodeContents(el)
        return [el.textContent, new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size] as const
      })
    )
    expect(lines.filter(([, n]) => n > 1)).toEqual([])
  })

  test("the protocol filter lists the application protocols anchor names, as it lists WireGuard", async ({ page }) => {
    // What the box searches, in words that fit it.
    await expect(search(page)).toHaveAttribute("placeholder", "Server, app, protocol or group")
    await expect(await choice(page, "Modbus/TCP")).toHaveAccessibleName("Modbus/TCP 1")
    await expect(await choice(page, "SQL Server")).toHaveAccessibleName("SQL Server 1")
    // Always listed, even when none was seen.
    await expect(await choice(page, "OPC UA")).toHaveAccessibleName("OPC UA 0")
    await pick(page, "Modbus/TCP")
    await expect(showing(page, 1)).toBeVisible()
    await expect(page).toHaveURL(/protocol=modbus/)
    await expect(shown(page).getByText("10.30.0.60:502")).toHaveCount(1)
  })
})

test("an application protocol inside TLS is found under both", async ({ page }) => {
  await page.goto("/discover/inventory?realm=office")
  await expect(await choice(page, "PostgreSQL")).toHaveAccessibleName("PostgreSQL 1")
  await pick(page, "PostgreSQL")
  await expect(showing(page, 1)).toBeVisible()
  await expect(shown(page).getByText("10.20.0.12:5432")).toHaveCount(1)
  // And still under TLS, which carries it.
  await pick(page, "PostgreSQL", false)
  await pick(page, "TLS")
  await search(page).fill("10.20.0.12:5432")
  await expect(showing(page, 1)).toBeVisible()
  await expect(shown(page).getByText("10.20.0.12:5432")).toHaveCount(1)
})

test("a list the API holds whole says nothing of a limit", async ({ page }) => {
  await page.goto("/discover/inventory?realm=office")
  await expect(showing(page, 31)).toBeVisible()
  await expect(page.getByRole("tablist", { name: "View" }).getByRole("tab", { name: "Connections 31" })).toBeVisible()
  await expect(page.getByText(/most at risk/)).toHaveCount(0)
})

test("an application protocol the console has no name for is listed by anchor's", async ({ page }) => {
  const word = "x-vendor-proprietary-fieldbus-v2"
  await page.route(/\/api\/guardian\/realms\/office\/inventory\?/, async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    body.services[0].appProtocol = word
    // And one anchor would have written with a transport's own word: one choice, under the transport's name.
    body.services[1].appProtocol = "tcp"
    await route.fulfill({ response, json: body })
  })
  await page.goto("/discover/inventory?realm=office")
  await expect(await choice(page, word)).toHaveAccessibleName(`${word} 1`)
  await expect(await choice(page, "Other TCP")).toHaveCount(1)
  await expect(page.getByRole("checkbox", { name: /^tcp \d+$/ })).toHaveCount(0)
  if (!isMobile(page)) {
    // However long anchor's word, its column is only as wide as its one-line heading: cut short there, whole in its title.
    const cell = tableRows(page).locator(`td[title="${word}"]`)
    await expect(cell).toHaveCount(1)
    const heading = (await page.getByRole("columnheader", { name: "Application protocol" }).boundingBox())!
    expect((await cell.boundingBox())!.width).toBeLessThanOrEqual(Math.max(128, heading.width) + 1)
    expect(await cell.evaluate((el) => el.scrollWidth > el.clientWidth), "cut short").toBe(true)
  }
})

test("a protocol in the address the console does not know is a choice to clear, whatever its word", async ({ page }) => {
  // A word every object carries is no more a listed protocol than any other unknown one.
  await page.goto("/discover/inventory?realm=office&protocol=constructor")
  await expect(showing(page, 0)).toBeVisible()
  await expect(await choice(page, "constructor")).toBeChecked()
})

test("up to seven pages the pager has a button for each @desktop", async ({ page }) => {
  await manyPairs(page, 70, 70)
  await page.goto("/discover/inventory?realm=office")
  const pager = page.getByRole("navigation", { name: "Pagination" })
  await expect(pager.getByRole("button", { name: /^Page \d+$/ })).toHaveText(["1", "2", "3", "4", "5", "6", "7"])
  await expect(pager.getByText("…")).toHaveCount(0)
})

/**
 * office's inventory with its pairs copied out to `n`, each its own server, and
 * the API's `total` beside them: a fleet past what one answer lists.
 */
async function manyPairs(page: Page, n: number, total: number) {
  await page.route(/\/api\/guardian\/realms\/office\/inventory\?/, async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    const pairs: { id: string; server: string }[] = body.services
    body.services = Array.from({ length: n }, (_, i) => ({ ...pairs[i % pairs.length], id: `${pairs[i % pairs.length].id}-${i}`, server: `host-${i}.example.net` }))
    body.total = total
    await route.fulfill({ response, json: body })
  })
}

test.describe("a fleet past one page of buttons", () => {
  test.beforeEach(async ({ page }) => {
    await manyPairs(page, 1000, 1234)
    await page.goto("/discover/inventory?realm=office")
  })

  test("the pager offers the first and last pages and those around the current one @desktop", async ({ page }) => {
    const pager = page.getByRole("navigation", { name: "Pagination" })
    const numbers = pager.getByRole("button", { name: /^Page \d+$/ })
    await expect(showing(page, 1000)).toBeVisible()
    await expect(pager.getByRole("button", { name: "Page 1", exact: true })).toHaveAttribute("aria-current", "page")
    // At either end five in a row, a gap, and the other end: never a button for each of the hundred.
    await expect(numbers).toHaveText(["1", "2", "3", "4", "5", "100"])
    await expect(pager.getByText("…")).toHaveCount(1)
    await expect(pager.getByRole("button", { name: "Page 50", exact: true })).toHaveCount(0)

    // In the middle the current page between its neighbours, a gap on each side.
    await pager.getByRole("button", { name: "Page 5", exact: true }).click()
    await expect(page.getByText(/^Showing 41–50 of 1000$/)).toBeVisible()
    await expect(numbers).toHaveText(["1", "4", "5", "6", "100"])
    await expect(pager.getByText("…")).toHaveCount(2)

    await pager.getByRole("button", { name: "Page 100", exact: true }).click()
    await expect(page.getByText(/^Showing 991–1000 of 1000$/)).toBeVisible()
    await expect(numbers).toHaveText(["1", "96", "97", "98", "99", "100"])
    // Every button within the panel: nothing cut off at its edge.
    const edges = await pager.evaluate((el) => [el.getBoundingClientRect().right, el.closest("[data-slot=card]")?.getBoundingClientRect().right ?? 0])
    expect(edges[0]).toBeLessThanOrEqual(edges[1])
  })

  test("the pager's buttons hold still as the page turns @desktop", async ({ page }) => {
    const pager = page.getByRole("navigation", { name: "Pagination" })
    const numbers = pager.getByRole("button", { name: /^Page \d+$/ })
    await pager.getByRole("button", { name: "Page 100", exact: true }).click()
    await expect(page.getByText(/^Showing 991–1000 of 1000$/)).toBeVisible()
    // Two presses in one spot go back two pages: Previous is still under the pointer after the first.
    const previous = await pager.getByRole("button", { name: "Previous page" }).boundingBox()
    if (!previous) throw new Error("no Previous button")
    const spot = [previous.x + previous.width / 2, previous.y + previous.height / 2] as const
    await page.mouse.click(...spot)
    await expect(page.getByText(/^Showing 981–990 of 1000$/)).toBeVisible()
    await page.mouse.click(...spot)
    await expect(page.getByText(/^Showing 971–980 of 1000$/)).toBeVisible()
    // Every place is as wide as the widest, "100" and a gap alike, so the places hold whatever they say.
    const widths = () => pager.evaluate((el) => [...new Set([...el.children].slice(1, -1).filter((c) => c.getBoundingClientRect().width > 0).map((c) => c.getBoundingClientRect().width))])
    expect(await widths()).toHaveLength(1)
    // From an end to the middle, where the pages offered change, and on to the other end.
    await pager.getByRole("button", { name: "Page 96", exact: true }).click()
    await expect(numbers).toHaveText(["1", "95", "96", "97", "100"])
    expect((await pager.getByRole("button", { name: "Previous page" }).boundingBox())?.x).toBe(previous.x)
    expect(await widths()).toHaveLength(1)
    await pager.getByRole("button", { name: "Page 1", exact: true }).click()
    await expect(page.getByText(/^Showing 1–10 of 1000$/)).toBeVisible()
    expect((await pager.getByRole("button", { name: "Previous page" }).boundingBox())?.x).toBe(previous.x)
  })

  test("between a phone and a wide screen the cards get the phone's pager, and the search's words fit @desktop", async ({ page }) => {
    await page.setViewportSize({ width: 700, height: 900 })
    const pager = page.getByRole("navigation", { name: "Pagination" })
    await expect(page.getByRole("list", { name: "Connections" })).toBeVisible()
    await expect(pager.getByText("Page 1 of 100")).toBeVisible()
    await expect(pager.getByRole("button", { name: /^Page \d+$/ })).toHaveCount(0)
    expect((await pager.getByRole("button", { name: "Next page" }).boundingBox())?.height).toBeGreaterThanOrEqual(44)
    // What the box searches is read whole, here where its letters are a phone's size.
    const fit = await search(page).evaluate((box: HTMLInputElement) => {
      const style = getComputedStyle(box)
      const ink = document.createElement("canvas").getContext("2d")
      if (!ink) return null
      ink.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
      return { words: ink.measureText(box.placeholder).width, room: box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) }
    })
    expect(fit && fit.words).toBeLessThanOrEqual(fit?.room ?? 0)
  })

  test("on a phone the pager says the page, between two thumb-sized buttons", async ({ page }) => {
    test.skip(!isMobile(page), "a phone's pager")
    const pager = page.getByRole("navigation", { name: "Pagination" })
    await expect(pager.getByText("Page 1 of 100")).toBeVisible()
    await expect(pager.getByRole("button", { name: /^Page \d+$/ })).toHaveCount(0)
    const next = pager.getByRole("button", { name: "Next page" })
    for (const button of [pager.getByRole("button", { name: "Previous page" }), next]) {
      const box = await button.boundingBox()
      expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(44)
    }
    await next.click()
    await expect(pager.getByText("Page 2 of 100")).toBeVisible()
  })

  test("the real count, and that only the most at risk are listed", async ({ page }) => {
    await expect(page.getByRole("tablist", { name: "View" }).getByRole("tab", { name: "Connections 1234" })).toBeVisible()
    await expect(page.getByText("1234 seen, the 1000 most at risk listed")).toBeVisible()
    // The overview's way here counts them all too.
    await page.goto("/discover?realm=office")
    await expect(page.getByRole("link", { name: "All 1234 pairs" })).toBeVisible()
  })

  test("over every realm the list is each realm's most at risk, and says so", async ({ page }) => {
    await page.goto("/discover/inventory")
    await expect(showing(page, 1013)).toBeVisible()
    await expect(page.getByText("1247 seen, 1013 listed: each realm's most at risk")).toBeVisible()
  })

  test("the tabs stay in the page's header, and the filters and the table each scroll on their own @desktop", async ({ page }) => {
    await page.getByRole("combobox", { name: "Rows" }).selectOption("50")
    await expect(tableRows(page)).toHaveCount(50)
    // The page fits the window: nothing scrolls but the rail and the table.
    expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeLessThanOrEqual(0)
    await tableRows(page).nth(5).hover()
    await page.mouse.wheel(0, 1200)
    // The rows moved inside the panel: something between a row and the page has scrolled.
    const panelScroll = () =>
      tableRows(page).first().evaluate((row) => {
        for (let el = row.parentElement; el && el !== document.body; el = el.parentElement) if (el.scrollTop > 0) return el.scrollTop
        return 0
      })
    await expect.poll(panelScroll).toBeGreaterThan(0)
    await expect(page.getByRole("columnheader", { name: "Key exchange" })).toBeInViewport()
    const filters = page.getByRole("complementary", { name: "Filters" })
    await filters.hover()
    await page.mouse.wheel(0, 1200)
    await expect.poll(() => filters.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
    await expect(page.getByRole("tablist", { name: "View" })).toBeInViewport()
    await expect(page.getByText(/nodes reporting/)).toBeInViewport()
    await expect(page.getByRole("navigation", { name: "Pagination" })).toBeInViewport()
  })

  test("on a phone the tabs stay pinned as the page scrolls, and the coverage line folds away", async ({ page }) => {
    test.skip(!isMobile(page), "a phone's page scrolls")
    await expect(showing(page, 1000)).toBeVisible()
    await expect(page.getByText(/nodes reporting/)).toBeInViewport()
    await page.mouse.wheel(0, 900)
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(300)
    const tabs = page.getByRole("tablist", { name: "View" })
    await expect(tabs).toBeInViewport()
    await expect(page.getByText(/nodes reporting/)).not.toBeInViewport()
    // Folded, the line leaves nothing: the tabs' rule is the pinned header's foot.
    const gap = async () => {
      const [head, row] = [await page.locator("[data-stuck]").boundingBox(), await tabs.boundingBox()]
      return head && row ? head.y + head.height - (row.y + row.height) : -1
    }
    await expect.poll(gap).toBeGreaterThanOrEqual(0)
    await expect.poll(gap).toBeLessThanOrEqual(2)
    // A view chosen from down the page starts at its top.
    await tabs.getByRole("tab", { name: /^Algorithms/ }).click()
    await expect(tabs.getByRole("tab", { name: /^Algorithms/ })).toHaveAttribute("aria-selected", "true")
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
    expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeGreaterThan(100)
  })
})

test("every realm, one realm at a time, summed, with the API's one CBOM of them all", async ({ page }) => {
  const asked: string[] = []
  page.on("request", (r) => {
    if (/\/api\/guardian\/realms\/[^/]+\/inventory\?/.test(r.url())) asked.push(new URL(r.url()).pathname)
  })
  await page.goto("/discover/inventory?realm=all")
  await expectRealm(page, "all")
  await expect(showing(page, 44)).toBeVisible()
  await expect(page.getByText("9 of 17 nodes reporting")).toBeVisible()
  for (const realm of ["g", "office", "field", "lab"]) expect(asked).toContain(`/api/guardian/realms/${realm}/inventory`)
  // A pair from field, beside office's.
  await search(page).fill("connectivity-check")
  await expect(showing(page, 1)).toBeVisible()
  await search(page).fill("")

  await page.getByRole("button", { name: "Export" }).click()
  await expect(page.getByRole("menu")).toContainText("All realms · 7 days · NIST / OMB")
  await expect(page.getByRole("menuitem", { name: /CycloneDX CBOM \(JSON, all realms\)/ })).toHaveAttribute(
    "href",
    "/api/guardian/inventory/cbom?window=7d&source=all&policy=nist"
  )
  // A CSV covers one realm: one per realm.
  await expect(page.getByRole("menuitem", { name: "field (CSV)" })).toHaveAttribute(
    "href",
    "/api/guardian/realms/field/inventory/csv?window=7d&source=all&policy=nist"
  )
})

test("algorithms: every group agreed, each leading to its connections", async ({ page }) => {
  await page.goto("/discover/inventory?realm=office&tab=algorithms")
  const tabs = page.getByRole("tablist", { name: "View" })
  await expect(tabs.getByRole("tab", { name: /^Algorithms \d+$/ })).toHaveAttribute("aria-selected", "true")
  await expect(page.getByText(/^Showing \d+–\d+ of \d+$/)).toBeVisible()
  await page.getByRole("button", { name: /^Open x25519\b/ }).click()
  await expect(page).toHaveURL(/group=x25519/)
  await expect(tabs.getByRole("tab", { name: /^Connections/ })).toHaveAttribute("aria-selected", "true")
  await expect(page.getByText("Group: x25519")).toBeVisible()
  await page.getByRole("button", { name: "Remove the group filter" }).click()
  await expect(showing(page, 31)).toBeVisible()
})

test.describe("observers", () => {
  test("who observes, who was never asked, and who is not reporting", async ({ page }) => {
    await page.goto("/discover/inventory?realm=office&tab=observers")
    const coverage = page.getByRole("tablist", { name: "Filter by coverage" })
    await expect(coverage.getByRole("tab", { name: "Observing 4" })).toBeVisible()
    await coverage.getByRole("tab", { name: "Not observing 1" }).click()
    await expect(page.getByRole("button", { name: /^Open ws-ops-04/ })).toBeVisible()
    // With --export naming the collector, or a node commissioned without it sends nothing.
    await expect(page.getByText("sudo conflux up --observe --export guardian.example.gov:443").filter({ visible: true })).toHaveCount(1)
    await expect(page.getByRole("button", { name: "Copy command" })).toHaveCount(1)
    await coverage.getByRole("tab", { name: "Not reporting 1" }).click()
    await expect(page.getByRole("button", { name: /^Open ws-ops-03/ })).toBeVisible()

    await coverage.getByRole("tab", { name: "All 6" }).click()
    await page.getByRole("button", { name: /^Open gateway-1/ }).click()
    await expect(nodeSheet(page, "gateway-1")).toBeVisible()
  })

  test("each node shape shows its own enable command", async ({ page }) => {
    // Dedicated data node (ws-ops-01): conflux datanode --observe
    await page.route(/\/api\/guardian\/realms\/office\/inventory\/machines\?/, async (route) => {
      const response = await route.fetch()
      const body = (await response.json()) as { name: string; state: string }[]
      const next = body.map((m) =>
        m.name === "ws-ops-01" ? { ...m, state: "not-observing", records: 0, lastRecordAt: null, safePct: null } : m
      )
      await route.fulfill({ response, json: next })
    })
    await page.goto("/discover/inventory?realm=office&tab=observers&coverage=not-observing")
    await expect(page.getByText("sudo conflux datanode --observe --export guardian.example.gov:443").filter({ visible: true })).toHaveCount(1)

    // Genesis node (genesis-1): conflux seed --observe
    await page.route(/\/api\/guardian\/realms\/g\/inventory\/machines\?/, async (route) => {
      const response = await route.fetch()
      const body = (await response.json()) as { name: string; state: string }[]
      const next = body.map((m) =>
        m.name === "genesis-1" ? { ...m, state: "not-observing", records: 0, lastRecordAt: null, safePct: null } : m
      )
      await route.fulfill({ response, json: next })
    })
    await page.goto("/discover/inventory?realm=g&tab=observers&coverage=not-observing")
    await expect(page.getByText("sudo conflux seed --observe --export guardian.example.gov:443").filter({ visible: true })).toHaveCount(1)

    // Observer-only node: conflux observe (no --observe)
    await page.route(/\/api\/guardian\/realms\/office\/nodes$/, async (route) => {
      const response = await route.fetch()
      const body = (await response.json()) as Record<string, unknown>[]
      body.push({ ...body[0], id: "n-obs-test", name: "scan-test", observer: true, gateway: false, dataNode: false, flows: false, address: null })
      await route.fulfill({ response, json: body })
    })
    await page.unroute(/\/api\/guardian\/realms\/office\/inventory\/machines\?/)
    await page.route(/\/api\/guardian\/realms\/office\/inventory\/machines\?/, async (route) => {
      const response = await route.fetch()
      await route.fulfill({
        response,
        json: [{ realmId: "office", nodeId: "n-obs-test", name: "scan-test", state: "not-observing", records: 0, lastRecordAt: null, safePct: null }],
      })
    })
    await page.goto("/discover/inventory?realm=office&tab=observers&coverage=not-observing")
    await expect(page.getByText("sudo conflux observe --export guardian.example.gov:443").filter({ visible: true })).toHaveCount(1)
  })
})

test("a realm nothing has been seen in says how to start, and never 0 at risk", async ({ page }) => {
  await page.goto("/discover/inventory?realm=lab")
  await expect(page.getByText("No traffic assessed yet")).toBeVisible()
  await expect(page.getByText("0 of 3 nodes reporting")).toBeVisible()
  await expect(page.getByText(/0 at risk/)).toHaveCount(0)
  await expect(page.getByText("Critical risk")).toHaveCount(0)
  await expect(page.getByText("sudo conflux up --observe --export guardian.example.gov:443")).toBeVisible()
  await page.getByRole("link", { name: "View observers" }).click()
  await expect(page.getByRole("button", { name: /^Open bench-3/ })).toBeVisible()
})

test("empty inventory adapts its command to the realm's node shapes", async ({ page }) => {
  const empty = async (route: import("@playwright/test").Route) => {
    const response = await route.fetch()
    const body = await response.json()
    body.summary = { ...body.summary, pairs: 0 }
    body.services = []
    await route.fulfill({ response, json: body })
  }
  // All-genesis realm (g): conflux seed --observe
  await page.route(/\/api\/guardian\/realms\/g\/inventory\?/, empty)
  await page.goto("/discover/inventory?realm=g")
  await expect(page.getByText("sudo conflux seed --observe --export guardian.example.gov:443")).toBeVisible()

  // Mixed-role realm (office has tunnel + dedicated data nodes): points to Observers tab
  await page.route(/\/api\/guardian\/realms\/office\/inventory\?/, empty)
  await page.goto("/discover/inventory?realm=office")
  await expect(page.getByText(/different roles/i)).toBeVisible()
  await expect(page.getByText(/sudo conflux /)).toHaveCount(0)
  await expect(page.getByRole("link", { name: "View observers" })).toBeVisible()
})

test("a window and a realm are asked of the API", async ({ page }) => {
  await page.goto("/discover/inventory?realm=office")
  await discoverScope(page, { window: "24 h" })
  // 10.20.0.32:443 was last seen five days ago.
  await expect(showing(page, 30)).toBeVisible()
  await expect(page).toHaveURL(/window=24h/)
  await discoverScope(page, { realm: "g" })
  await expect(showing(page, 5)).toBeVisible()
  await expect(page).toHaveURL(/realm=g/)
})

test.describe("roles", () => {
  test("auditors and up find it under Discover and in the jump list", async ({ page }) => {
    await asRole(page, "auditor")
    await page.goto("/overview")
    await openPage(page, "Discovery", "Inventory")
    await expect(page).toHaveURL(/\/discover\/inventory$/)
    // The top bar's scope opens on every realm.
    await expectRealm(page, "all")
    await expect(page.getByText("9 of 17 nodes reporting")).toBeVisible()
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
    await expect(products.getByRole("link", { name: "Network", exact: true })).toBeVisible()
    await expect(products.getByRole("link", { name: "Discovery", exact: true })).toHaveCount(0)

    await page.goto("/discover/inventory")
    await expect(page.getByText("Auditor role required")).toBeVisible()
    await expect(page.getByText("The PQC inventory is available to the Auditor, Manager and Admin roles.")).toBeVisible()
    await expect(page.getByRole("tablist", { name: "View" })).toHaveCount(0)
    expect(asked).toEqual([])
  })
})
