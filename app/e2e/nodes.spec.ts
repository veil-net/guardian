import { readFile } from "node:fs/promises"

import { asRole, chooseRealm, dialog, expect, expectNoOverlay, expectRefusal, expectScope, nodeSheet, savesOf, tableRows, test, toast, watchSaves } from "./fixtures"

/** Morgan Hale's Keycloak id, as the fixture accounts carry it. */
const HALE = "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0002"

test.beforeEach(async ({ page }) => {
  await page.goto("/protect/nodes")
})

test("search matches name, address, AnchorID and owner, and says when nothing does", async ({ page }) => {
  const search = page.getByRole("searchbox", { name: "Search nodes" })
  await search.fill("rugged")
  await expect(tableRows(page)).toHaveCount(5)
  await search.fill("10.20.0.50")
  await expect(tableRows(page)).toHaveCount(1)
  await expect(tableRows(page)).toContainText("gateway-2")
  await search.fill("Morgan Hale")
  await expect(tableRows(page)).toHaveCount(4)
  await search.fill("zzz-no-such-node")
  await expect(page.getByText("No node matches.")).toBeVisible()
  await page.getByRole("button", { name: "Clear filters" }).click()
  await expect(search).toHaveValue("")
  await expect(tableRows(page)).toHaveCount(10)
})

test("a realm narrows the list and its counts, and the address keeps it", async ({ page }) => {
  await chooseRealm(page, "field")
  await expect(page).toHaveURL(/\/protect\/nodes\?realm=field$/)
  await expect(page.getByRole("tab", { name: "All 6" })).toHaveAttribute("aria-selected", "true")
  await expect(tableRows(page)).toHaveCount(6)
  await expect(tableRows(page).first()).toContainText("field")
  await page.reload()
  await expectScope(page, "field")
})

test("refresh reads the fleet again, and says when", async ({ page }) => {
  const toolbar = page.getByRole("button", { name: "Refresh nodes" })
  await expect(page.getByText("Updated just now")).toBeVisible()
  const [asked] = await Promise.all([
    page.waitForRequest((r) => r.url().endsWith("/realms/office/nodes") && r.method() === "GET"),
    toolbar.click(),
  ])
  expect(asked).toBeTruthy()
  await expect(toolbar).toBeEnabled()
})

test("filters carry counts, are reachable by keyboard, and sit in the address", async ({ page }) => {
  const filters = page.getByRole("tablist", { name: "Filter nodes" })
  await expect(filters.getByRole("tab", { name: "All 18" })).toHaveAttribute("aria-selected", "true")
  await filters.getByRole("tab", { name: "Connected 15" }).click()
  await expect(tableRows(page)).toHaveCount(10)
  await expect(page).toHaveURL(/\?filter=connected$/)
  await page.keyboard.press("ArrowRight")
  await page.keyboard.press("Enter")
  await expect(filters.getByRole("tab", { name: "Not reporting 2" })).toHaveAttribute("aria-selected", "true")
  await expect(tableRows(page)).toHaveCount(2)
  await expect(tableRows(page).filter({ hasText: "ws-ops-03" })).toContainText("Not reporting")
  await filters.getByRole("tab", { name: "Revoked 1" }).click()
  await expect(tableRows(page)).toHaveCount(1)
  await expect(tableRows(page)).toContainText("Revoked")
})

test("each row says the machine's state, how it is reached, its credential and its owner @desktop", async ({ page }) => {
  const genesis = tableRows(page).filter({ hasText: "genesis-1" })
  await expect(genesis).toContainText("Connected")
  await expect(genesis).toContainText(/Public · relays \d+/)
  await expect(genesis.getByRole("progressbar", { name: "genesis-1 credential remaining" })).toBeVisible()
  await expect(genesis).toContainText("Observing")
  await expect(tableRows(page).filter({ hasText: "gateway-2" })).toContainText("Morgan Hale")
  await expect(tableRows(page).filter({ hasText: "ws-ops-04" })).toContainText("Off")
})

test("pages ten at a time, or more on request", async ({ page }) => {
  await expect(tableRows(page)).toHaveCount(10)
  await expect(page.getByText("Showing 1–10 of 18")).toBeVisible()
  await page.getByRole("button", { name: "Next page" }).click()
  await expect(tableRows(page)).toHaveCount(8)
  await expect(page.getByRole("button", { name: "Next page" })).toBeDisabled()
  await page.getByRole("combobox", { name: "Rows" }).selectOption("20")
  await expect(tableRows(page)).toHaveCount(18)
  // A new search starts from the first page again.
  await page.getByRole("combobox", { name: "Rows" }).selectOption("10")
  await page.getByRole("button", { name: "Next page" }).click()
  await expect(page.getByText("Showing 11–18 of 18")).toBeVisible()
  await page.getByRole("searchbox", { name: "Search nodes" }).fill("o")
  await expect(page.getByText(/Showing 1–/)).toBeVisible()
})

test("exports the rows on screen as CSV", async ({ page }) => {
  await chooseRealm(page, "office")
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export CSV" }).click()])
  expect(download.suggestedFilename()).toBe("nodes-2026-09-23.csv")
  const lines = (await readFile((await download.path())!, "utf8")).trim().split(/\r?\n/)
  expect(lines).toHaveLength(7)
  expect(lines[0]).toBe("Node,Realm,Overlay address,Public address,Status,Reached,Peers,Credential,Not after,Owner,Observer,AnchorID")
  expect(lines.find((l) => l.startsWith("gateway-2,"))).toContain(",Morgan Hale,")
  await expect(toast(page, "nodes-2026-09-23.csv downloaded · 6 rows.")).toBeVisible()
})

test.describe("the owner", () => {
  test("filters by owner, in the address, so a link opens it", async ({ page }) => {
    const owner = page.getByRole("combobox", { name: "Owner" })
    await expect(owner.locator("option")).toHaveText(["Any owner", "Morgan Hale · 4", "Rhea Okafor · 14"])
    await owner.selectOption(HALE)
    await expect(page).toHaveURL(new RegExp(`\\?owner=${HALE}$`))
    await expect(page.getByRole("tab", { name: "All 4" })).toHaveAttribute("aria-selected", "true")
    await expect(tableRows(page)).toHaveCount(4)
    for (const name of ["gateway-2", "bench-1", "bench-2", "bench-3"]) await expect(tableRows(page).filter({ hasText: name })).toHaveCount(1)

    // Opened from a link, with a filter beside it.
    await page.goto(`/protect/nodes?owner=${HALE}&realm=lab`)
    await expect(owner).toHaveValue(HALE)
    await expect(tableRows(page)).toHaveCount(3)
    await owner.selectOption("")
    await expect(page).toHaveURL(/\/protect\/nodes\?realm=lab$/)
  })

  // The table's pencil is a wide screen's; a phone hands on in the sheet.
  test("a manager hands a machine on in place, choosing an enabled person, and it is on record @desktop", async ({ page }) => {
    const row = tableRows(page).filter({ hasText: "ws-ops-02" })
    await row.getByRole("button", { name: "Edit owner of ws-ops-02" }).click()
    const form = row.getByRole("form", { name: "Edit owner of ws-ops-02" })
    const select = form.getByRole("combobox", { name: "Owner" })
    await expect(select).toBeFocused()
    await expect(select).toHaveValue("0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0001")
    // Only an enabled person can answer for a machine: Jo Wren's account is disabled.
    await expect(select.locator("option", { hasText: "j.wren" })).toHaveCount(0)
    await select.selectOption({ label: "Morgan Hale · m.hale" })
    await form.getByRole("button", { name: "Transfer" }).click()

    await expect(toast(page, "Ownership of ws-ops-02 transferred to Morgan Hale.")).toBeVisible()
    await expect(form).toBeHidden()
    await expect(row).toContainText("Morgan Hale")
    await expect(row.getByRole("button", { name: "Edit owner of ws-ops-02" })).toBeFocused()
    await expect(page.getByRole("combobox", { name: "Owner" }).locator("option", { hasText: "Morgan Hale" })).toHaveText("Morgan Hale · 5")

    // Recorded as a control action, from and to.
    await page.goto("/protect/access?realm=office")
    const activity = page.locator("[data-slot=card]").filter({ has: page.getByText("Control activity", { exact: true }) })
    await expect(activity.locator("tbody tr").first()).toContainText("r.okafor transferred ownership of ws-ops-02")
    await expect(activity.locator("tbody tr").first()).toContainText("to m.hale")
  })

  test("in the sheet, Escape leaves the edit and the owner as it was", async ({ page }) => {
    await page.getByRole("button", { name: "Open gateway-2" }).click()
    const sheet = nodeSheet(page, "gateway-2")
    await expect(sheet.getByRole("region", { name: "gateway-2 details" })).toContainText("Morgan Hale")
    await sheet.getByRole("button", { name: "Edit owner of gateway-2" }).click()
    const form = sheet.getByRole("form", { name: "Edit owner of gateway-2" })
    const select = form.getByRole("combobox", { name: "Owner" })
    await expect(select).toBeFocused()
    await select.selectOption({ label: "Rhea Okafor · r.okafor" })
    await page.keyboard.press("Escape")
    await expect(form).toBeHidden()
    // Still open, not closing: a closing sheet stays visible through its exit.
    await expect(sheet).toHaveAttribute("data-open")
    await expect(sheet).not.toHaveAttribute("data-ending-style")
    await expect(sheet.getByRole("region", { name: "gateway-2 details" })).toContainText("Morgan Hale")
  })

  for (const how of ["click", "Enter", "Space"] as const) {
    test(`in the sheet, an edit opened by ${how} keeps focus where frames lag behind`, async ({ page }) => {
      // A busy machine: each frame a little late, so the sheet's own focus restore
      // for the pencil that went can land after the field's autofocus.
      await page.addInitScript(() => {
        const frame = window.requestAnimationFrame.bind(window)
        window.requestAnimationFrame = (cb) => window.setTimeout(() => frame(cb), 150)
        window.cancelAnimationFrame = (id) => window.clearTimeout(id)
      })
      await page.reload()
      await page.getByRole("button", { name: "Open gateway-2" }).click()
      const sheet = nodeSheet(page, "gateway-2")
      const pencil = sheet.getByRole("button", { name: "Edit owner of gateway-2" })
      if (how === "click") await pencil.click()
      else await pencil.press(how)
      const select = sheet.getByRole("form", { name: "Edit owner of gateway-2" }).getByRole("combobox", { name: "Owner" })
      await expect(select).toBeVisible()
      // Once the frames queued by then have run, the sheet's restore among them.
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
      await expect(select).toBeFocused()
      await page.keyboard.press("Escape")
      await expect(sheet).toHaveAttribute("data-open")
      await expect(sheet).not.toHaveAttribute("data-ending-style")
    })
  }

  test("a revoked machine keeps its owner: the pencil says why it cannot", async ({ page }) => {
    await page.getByRole("tablist", { name: "Filter nodes" }).getByRole("tab", { name: /^Revoked/ }).click()
    await page.getByRole("button", { name: "Open rugged-05" }).click()
    const pencil = nodeSheet(page, "rugged-05").getByRole("button", { name: "Edit owner of rugged-05" })
    await expect(pencil).toBeDisabled()
    await pencil.locator("xpath=..").hover()
    await expect(page.locator("[data-slot=tooltip-content]")).toContainText("A revoked node keeps the owner it had")
  })

  test("the API's refusal is shown in the edit, in its words", async ({ page }) => {
    expectRefusal(page, 409)
    await page.route("**/api/guardian/realms/office/nodes/n-ws-ops-01", (route) =>
      route.request().method() === "PATCH"
        ? route.fulfill({ status: 409, json: { message: "m.hale is disabled. Enable the account first, or choose another." } })
        : route.fallback()
    )
    await page.getByRole("button", { name: "Open ws-ops-01" }).click()
    const sheet = nodeSheet(page, "ws-ops-01")
    await sheet.getByRole("button", { name: "Edit owner of ws-ops-01" }).click()
    const form = sheet.getByRole("form", { name: "Edit owner of ws-ops-01" })
    await form.getByRole("combobox", { name: "Owner" }).selectOption({ label: "Morgan Hale · m.hale" })
    await form.getByRole("button", { name: "Transfer" }).click()
    await expect(form.getByRole("alert")).toContainText("m.hale is disabled.")
  })

  test("a user reads their own node's owner with no pencil, and an auditor has no Protect access", async ({ page }) => {
    await asRole(page, "user")
    await page.reload()
    await page.getByRole("button", { name: "Open gateway-1" }).click()
    const sheet = nodeSheet(page, "gateway-1")
    await expect(sheet.getByRole("region", { name: "gateway-1 details" })).toContainText("r.okafor")
    await expect(page.getByRole("button", { name: /^Edit owner of/ })).toHaveCount(0)

    await asRole(page, "auditor")
    await page.reload()
    await expect(page.getByText("Manager or User role required")).toBeVisible()
  })
})

test("a row opens its machine by pointer or keyboard, and Escape closes it", async ({ page }) => {
  await page.getByRole("button", { name: "Open gateway-1" }).click()
  const sheet = nodeSheet(page, "gateway-1")
  await expect(sheet).toBeVisible()
  await expect(sheet).toContainText("conflux up --subnet 192.168.20.0/24")
  await expect(sheet).toContainText("Connected")
  await expect(sheet.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true")
  await expect(sheet.getByRole("region", { name: "gateway-1 details" })).toContainText("Owner and placement")
  await sheet.getByRole("tab", { name: "Telemetry" }).click()
  await expect(sheet.getByRole("region", { name: "Connectivity" }).getByText("Connections")).toBeVisible()
  await sheet.getByRole("tab", { name: "Renewals" }).click()
  await expect(sheet.getByText("Last renewal")).toBeVisible()
  await page.keyboard.press("Escape")
  await expectNoOverlay(page)
  await expect(page.getByRole("button", { name: "Open gateway-1" })).toBeFocused()

  await page.getByRole("button", { name: "Open genesis-2" }).focus()
  await page.keyboard.press("Enter")
  await expect(nodeSheet(page, "genesis-2")).toContainText("gen2.example.gov:4700")
})

test("a machine that exports nothing is still read in-band", async ({ page }) => {
  await page.getByRole("searchbox", { name: "Search nodes" }).fill("bench-3")
  await page.getByRole("button", { name: "Open bench-3" }).click()
  const sheet = nodeSheet(page, "bench-3")
  await expect(sheet).toContainText("None (no OTLP export)")
  await sheet.getByRole("tab", { name: "Telemetry" }).click()
  await expect(sheet).toContainText("In-band · answered")
  await expect(sheet.getByText("Uptime")).toBeVisible()
})

test("a machine's client certificate is named in its sheet, and opens", async ({ page }) => {
  await page.getByRole("button", { name: "Open gateway-1" }).click()
  const sheet = nodeSheet(page, "gateway-1")
  const cert = sheet.getByRole("region", { name: "Client certificate" })
  await expect(cert).toContainText("ML-DSA-44")
  await cert.getByRole("button", { name: "Open certificate" }).click()
  await expect(page.locator("[data-slot=sheet-content]").filter({ hasText: "Public key pin" })).toBeVisible()
})

test.describe("revoking", () => {
  test("waits for the node's name, then stops renewing it", async ({ page }) => {
    await page.getByRole("button", { name: "Open ws-ops-03" }).click()
    const sheet = nodeSheet(page, "ws-ops-03")
    await sheet.getByRole("button", { name: "Revoke" }).click()

    const confirm = dialog(page, "Revoke ws-ops-03?")
    const stop = confirm.getByRole("button", { name: "Revoke node" })
    // What it does, in order: now, when its credential runs out, and whether it can be undone.
    const what = confirm.getByRole("definition")
    await expect(what).toHaveText([
      "Its next renewal is refused. Its telemetry credential is removed, so telemetry stops.",
      "Its current credential expires, in 3 days, and it stops working. Until then it can still reach office.",
      "Not possible. To return the node to service, commission it again; it receives a new AnchorID.",
    ])
    await expect(confirm.getByRole("term")).toHaveText(["Now", "27 Sep 2026", "Undo"])
    await expect(stop).toBeDisabled()
    await confirm.getByLabel(/to confirm/).fill("ws-ops-0")
    await expect(stop).toBeDisabled()
    await confirm.getByLabel(/to confirm/).fill("ws-ops-03")
    await stop.click()

    await expect(toast(page, "ws-ops-03 revoked")).toBeVisible()
    await expect(confirm).toBeHidden()
    await expect(sheet.getByText("Revoked", { exact: true })).toBeVisible()
    await expect(sheet.getByRole("button", { name: "Revoke" })).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(page.getByRole("tab", { name: "Revoked 2" })).toBeVisible()
  })

  test("cancelling leaves the node alone", async ({ page }) => {
    await page.getByRole("button", { name: "Open ws-ops-02" }).click()
    await nodeSheet(page, "ws-ops-02").getByRole("button", { name: "Revoke" }).click()
    await dialog(page, "Revoke ws-ops-02?").getByRole("button", { name: "Cancel" }).click()
    await expect(dialog(page, "Revoke ws-ops-02?")).toBeHidden()
    await expect(nodeSheet(page, "ws-ops-02").getByRole("button", { name: "Revoke" })).toBeVisible()
  })
})

test("the manifest can be downloaded again for a rebuilt machine", async ({ page }) => {
  await page.getByRole("button", { name: "Open gateway-2" }).click()
  await nodeSheet(page, "gateway-2").getByRole("button", { name: "Download manifest again" }).click()
  const manifest = dialog(page, "Manifest for gateway-2")
  await expect(manifest).toContainText("Every download is logged.")
  const [download] = await Promise.all([page.waitForEvent("download"), manifest.getByRole("button", { name: /Download gateway-2\.b64/ }).click()])
  expect(download.suggestedFilename()).toBe("gateway-2.b64")
})

test("a file the console makes is saved from a link in the page, its address kept past the click", async ({ page }) => {
  await watchSaves(page)
  await page.reload()
  // A table's export and a node's manifest: every file made here is saved one way.
  await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export CSV" }).click()])
  await page.getByRole("button", { name: "Open gateway-2" }).click()
  await nodeSheet(page, "gateway-2").getByRole("button", { name: "Download manifest again" }).click()
  const manifest = dialog(page, "Manifest for gateway-2")
  const [download] = await Promise.all([page.waitForEvent("download"), manifest.getByRole("button", { name: /Download gateway-2\.b64/ }).click()])
  expect((await readFile((await download.path())!, "utf8")).length).toBeGreaterThan(0)
  const saved = { href: expect.stringMatching(/^blob:/), attached: true, revokedInClick: false }
  expect(await savesOf(page)).toEqual([saved, saved])
})
