import { readFile } from "node:fs/promises"

import { dialog, expect, expectNoOverlay, holdAnswers, nodeSheet, tableRows, test, toast } from "./fixtures"

test.use({ permissions: ["clipboard-read", "clipboard-write"] })

test.beforeEach(async ({ page }) => {
  await page.goto("/nodes")
  await page.getByRole("button", { name: "Commission node" }).click()
})

test("the compartment offered follows the realm picked, until the operator writes one", async ({ page }) => {
  const form = dialog(page, "Commission a node")
  const taints = form.getByLabel("Taints")
  await expect(taints).toHaveValue("office")
  await form.getByLabel("Realm").selectOption("field")
  await expect(taints).toHaveValue("field")

  await taints.fill("ops")
  await form.getByLabel("Realm").selectOption("lab")
  await expect(taints).toHaveValue("ops")
})

test("commissions a member, hands over its manifest once, and lists it", async ({ page }) => {
  const form = dialog(page, "Commission a node")
  await expect(form.getByLabel("Realm")).toHaveValue("office")
  await expect(form.getByLabel("Name")).toBeFocused()
  await expect(form.getByLabel("Taints")).toHaveValue("office")
  await expect(form.getByLabel(/Overlay address/)).toHaveAttribute("placeholder", "lowest free: 10.20.0.2")
  await form.getByLabel("Name").fill("gateway-3")
  await form.getByLabel(/Description/).fill("Annex LAN")
  const [commissioned] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/nodes") && r.request().method() === "POST"),
    form.getByRole("button", { name: "Commission and sign" }).click(),
  ])
  // The answer carries the machine's identity seed: nothing may keep it.
  expect(commissioned.headers()["cache-control"]).toBe("no-store")

  const manifest = dialog(page, "gateway-3 is commissioned")
  await expect(manifest).toContainText("Signed from the office sub-realm root · valid 90 days.")
  await expect(manifest).toContainText("Shown once.")
  await expect(manifest).toContainText("sudo conflux enrol --manifest gateway-3.b64")
  await expect(manifest).toContainText("returns to 10.20.0.2 after a reboot")

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    manifest.getByRole("button", { name: "Download gateway-3.b64" }).click(),
  ])
  expect(download.suggestedFilename()).toBe("gateway-3.b64")
  const doc = JSON.parse(Buffer.from(await readFile((await download.path())!, "utf8"), "base64").toString())
  expect(doc).toMatchObject({ formatVersion: 1, kind: "anchor", renewalAuth: "node-secret", ipv4: "10.20.0.2/24", taints: ["office"] })
  expect(doc.realm).toMatch(/^realm/)

  await manifest.getByRole("button", { name: "Copy" }).click()
  await expect(manifest.getByRole("button", { name: "Copied" })).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(Buffer.from(JSON.stringify(doc)).toString("base64"))

  await manifest.getByRole("button", { name: "I have stored it" }).click()
  await expectNoOverlay(page)
  await page.getByRole("searchbox", { name: "Search nodes" }).fill("gateway-3")
  await expect(tableRows(page)).toHaveCount(1)
  await expect(tableRows(page)).toContainText("90 days")
  await expect(tableRows(page)).toContainText("never")
  await expect(page.getByRole("tab", { name: "All 19" })).toBeVisible()
})

test("a manifest that lands after its dialog was closed is never shown", async ({ page }) => {
  const release = await holdAnswers(page, "**/api/guardian/realms/*/nodes", "POST")
  const form = dialog(page, "Commission a node")
  await form.getByLabel("Name").fill("gateway-3")
  await form.getByRole("button", { name: "Commission and sign" }).click()
  await expect(form.getByRole("button", { name: "Signing…" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expectNoOverlay(page)

  // The node is commissioned all the same; its manifest is dropped unseen, not
  // opened over whatever the operator turned to.
  release()
  await expect(toast(page, "gateway-3 is commissioned — download its manifest from its sheet.")).toBeVisible()
  await expectNoOverlay(page)

  // And it is there to fetch again, on the record.
  await page.getByRole("searchbox", { name: "Search nodes" }).fill("gateway-3")
  await expect(tableRows(page)).toHaveCount(1)
  await page.getByRole("button", { name: "Open gateway-3" }).click()
  await nodeSheet(page, "gateway-3").getByRole("button", { name: "Download manifest again" }).click()
  await expect(dialog(page, "Manifest for gateway-3")).toContainText("sudo conflux enrol --manifest gateway-3.b64")
})

test("refuses what the API would refuse, with the reason", async ({ page }) => {
  const form = dialog(page, "Commission a node")
  const submit = form.getByRole("button", { name: "Commission and sign" })
  const error = form.getByRole("alert")
  const name = form.getByLabel("Name")

  await submit.click()
  await expect(error).toHaveText("Give the node a name.")

  await name.fill("gate/way")
  await submit.click()
  await expect(error).toHaveText("Names take letters, numbers, spaces, hyphens and underscores — up to 64.")

  await name.fill("gateway-1")
  await submit.click()
  await expect(error).toHaveText("An active node in this realm is already called gateway-1.")

  await name.fill("gateway-9")
  await form.getByLabel("Taints").fill("office, has space")
  await submit.click()
  await expect(error).toContainText("Taint “has space” has a character conflux will not carry")

  await form.getByLabel("Taints").fill("office")
  await form.getByLabel(/Overlay address/).fill("10.30.0.9")
  await submit.click()
  await expect(error).toHaveText("10.30.0.9 is not inside office’s range 10.20.0.0/24.")

  await form.getByLabel(/Overlay address/).fill("10.20.0.5")
  await submit.click()
  await expect(error).toHaveText("10.20.0.5 is taken in office. The same address in another sub-realm would be fine.")

  // Typing again clears the complaint.
  await name.fill("gateway-10")
  await expect(error).toHaveCount(0)
})

test("a genesis node asks for its public address instead of taints", async ({ page }) => {
  const form = dialog(page, "Commission a node")
  await form.getByLabel("Realm").selectOption("g")
  await expect(form.getByText("Derived from the guardian realm")).toBeVisible()
  await expect(form.getByLabel("Taints")).toHaveCount(0)
  await form.getByLabel("Name").fill("genesis-4")
  await form.getByRole("button", { name: "Commission and sign" }).click()
  await expect(form.getByRole("alert")).toHaveText("A genesis node needs the public address it will listen on.")
  await form.getByLabel("Public address").fill("genesis-4.example.gov:4700")
  await form.getByRole("button", { name: "Commission and sign" }).click()
  await expect(dialog(page, "genesis-4 is commissioned")).toContainText("Signed from the guardian realm root")
})

test("cancel commissions nothing", async ({ page }) => {
  const form = dialog(page, "Commission a node")
  await form.getByLabel("Name").fill("never-made")
  await form.getByRole("button", { name: "Cancel" }).click()
  await expectNoOverlay(page)
  await expect(page.getByRole("tab", { name: "All 18" })).toBeVisible()
})
