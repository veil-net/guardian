import { readFile } from "node:fs/promises"

import {
  commissionToReview,
  dialog,
  expect,
  expectNoOverlay,
  holdAnswers,
  isMobile,
  nodeSheet,
  tableRows,
  test,
  toast,
} from "./fixtures"

test.use({ permissions: ["clipboard-read", "clipboard-write"] })

test.beforeEach(async ({ page }) => {
  await page.goto("/protect/nodes")
  await page.getByRole("button", { name: "Commission node" }).click()
})

const realm = (form: import("@playwright/test").Locator, name: string) =>
  form.getByRole("radio", { name: new RegExp(`^${name}`) })

test("one step at a time, with the way back to each", async ({ page }) => {
  const form = dialog(page, "Commission node")
  // The labelled step header says where the flow is.
  await expect(form.getByText("Step 1 of 4")).toBeVisible()
  await expect(form.getByRole("group", { name: "Realm" })).toBeVisible()
  // Each realm says how long its delegation, or the realm credential, has left.
  await expect(form.getByText("Delegation 7 d")).toBeVisible()
  await expect(realm(form, "office")).toBeChecked()
  await expect(form.getByRole("button", { name: "Back", exact: true })).toHaveCount(0)

  await form.getByRole("button", { name: "Next" }).click()
  await expect(form.getByLabel("Name", { exact: true })).toBeFocused()
  await form.getByLabel("Name", { exact: true }).fill("gateway-3")
  await form.getByRole("button", { name: "Back", exact: true }).click()
  await expect(realm(form, "office")).toBeChecked()
  await form.getByRole("button", { name: "Next" }).click()
  await expect(form.getByLabel("Name", { exact: true })).toHaveValue("gateway-3")

  await form.getByRole("button", { name: "Next" }).click()
  await form.getByRole("button", { name: "Next" }).click()
  const review = form.getByRole("definition")
  await expect(form).toContainText("office · Member")
  await expect(review.filter({ hasText: "gateway-3" })).toBeVisible()
  await expect(form).toContainText("10.20.0.2 · lowest free")

  // A choice in the review leads back to the step that made it, and a done step is a way back too.
  await form.getByRole("button", { name: "Change name" }).click()
  await expect(form.getByLabel("Name", { exact: true })).toHaveValue("gateway-3")
  await expect(form.getByText("Step 2 of 4")).toBeVisible()
  // A wide screen names each step under its bar, and a done one leads back; a phone has Back.
  if (isMobile(page)) {
    await form.getByRole("button", { name: "Back", exact: true }).click()
  } else {
    await form.getByRole("button", { name: "Back to Realm" }).click()
  }
  await expect(realm(form, "office")).toBeChecked()
})

test("the compartment offered follows the realm picked, until the operator writes one", async ({ page }) => {
  const form = dialog(page, "Commission node")
  const next = form.getByRole("button", { name: "Next" })
  const back = form.getByRole("button", { name: "Back", exact: true })
  const compartments = form.getByLabel("Compartments", { exact: true })

  await next.click()
  await expect(compartments).toHaveValue("office")
  await back.click()
  await realm(form, "field").check()
  await next.click()
  await expect(compartments).toHaveValue("field")

  await compartments.fill("ops")
  await back.click()
  await realm(form, "lab").check()
  await next.click()
  await expect(compartments).toHaveValue("ops")
})

test("commissions a member, hands over its manifest once, and lists it", async ({ page }) => {
  const form = dialog(page, "Commission node")
  await expect(realm(form, "office")).toBeChecked()
  await form.getByRole("button", { name: "Next" }).click()
  await expect(form.getByLabel("Name", { exact: true })).toBeFocused()
  await expect(form.getByLabel("Compartments", { exact: true })).toHaveValue("office")
  await expect(form.getByLabel(/Overlay address/)).toHaveAttribute("placeholder", "Lowest free: 10.20.0.2")
  await form.getByLabel("Name", { exact: true }).fill("gateway-3")
  await form.getByRole("button", { name: "Next" }).click()
  await form.getByLabel(/Description/).fill("Annex LAN")
  await form.getByRole("button", { name: "Next" }).click()
  await expect(form).toContainText("Annex LAN")
  const [commissioned] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/nodes") && r.request().method() === "POST"),
    form.getByRole("button", { name: "Commission and sign" }).click(),
  ])
  // The answer carries the machine's identity seed: nothing may keep it.
  expect(commissioned.headers()["cache-control"]).toBe("no-store")

  const manifest = dialog(page, "gateway-3 commissioned")
  await expect(manifest).toContainText("Signed from the office sub-realm root · valid 90 days.")
  await expect(manifest).toContainText("Shown once.")
  await expect(manifest).toContainText("sudo conflux enrol --manifest gateway-3.b64")
  // It exports flows, the default, which only conflux's observer records.
  await expect(manifest).toContainText("sudo conflux up --observe")
  await expect(manifest).toContainText("keeps 10.20.0.2 across reboots")

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    manifest.getByRole("button", { name: "Download gateway-3.b64" }).click(),
  ])
  expect(download.suggestedFilename()).toBe("gateway-3.b64")
  const doc = JSON.parse(Buffer.from(await readFile((await download.path())!, "utf8"), "base64").toString())
  expect(doc).toMatchObject({ formatVersion: 1, kind: "anchor", renewalAuth: "node-secret", ipv4: "10.20.0.2/24", taints: ["office"] })
  expect(doc.realm).toMatch(/^realm/)

  await manifest.getByRole("button", { name: "Copy", exact: true }).click()
  await expect(manifest.getByRole("button", { name: "Copied" })).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(Buffer.from(JSON.stringify(doc)).toString("base64"))

  await manifest.getByRole("button", { name: "Done" }).click()
  await expectNoOverlay(page)
  await page.getByRole("searchbox", { name: "Search nodes" }).fill("gateway-3")
  await expect(tableRows(page)).toHaveCount(1)
  await expect(tableRows(page)).toContainText("90 d")
  await expect(tableRows(page)).toContainText("Never reported")
  await expect(page.getByRole("tab", { name: "All 19" })).toBeVisible()
})

test("a manifest that lands after its dialog was closed is never shown", async ({ page }) => {
  const release = await holdAnswers(page, "**/api/guardian/realms/*/nodes", "POST")
  const form = dialog(page, "Commission node")
  await commissionToReview(form, "gateway-3")
  await form.getByRole("button", { name: "Commission and sign" }).click()
  await expect(form.getByRole("button", { name: "Signing…" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expectNoOverlay(page)

  // The node is commissioned all the same; its manifest is dropped unseen, not
  // opened over whatever the operator turned to.
  release()
  await expect(toast(page, "gateway-3 commissioned. Download its manifest from the node details.")).toBeVisible()
  await expectNoOverlay(page)

  // And it is there to fetch again, on the record.
  await page.getByRole("searchbox", { name: "Search nodes" }).fill("gateway-3")
  await expect(tableRows(page)).toHaveCount(1)
  await page.getByRole("button", { name: "Open gateway-3" }).click()
  await nodeSheet(page, "gateway-3").getByRole("button", { name: "Download manifest again" }).click()
  await expect(dialog(page, "Manifest for gateway-3")).toContainText("sudo conflux enrol --manifest gateway-3.b64")
})

test("refuses what the API would refuse, with the reason, before moving on", async ({ page }) => {
  const form = dialog(page, "Commission node")
  const next = form.getByRole("button", { name: "Next" })
  const error = form.getByRole("alert")
  await next.click()
  const name = form.getByLabel("Name", { exact: true })

  await next.click()
  await expect(error).toHaveText("Enter a name for the node.")
  // Said under the field it belongs to, which is marked invalid and described by it.
  await expect(name).toHaveAttribute("aria-invalid", "true")
  await expect(name).toHaveAccessibleDescription(/Enter a name for the node\.$/)

  await name.fill("gate/way")
  await next.click()
  await expect(error).toHaveText("Use letters, numbers, spaces, hyphens and underscores (up to 64 characters).")

  await name.fill("gateway-1")
  await next.click()
  await expect(error).toHaveText("An active node named gateway-1 already exists in this realm.")

  await name.fill("gateway-9")
  await form.getByLabel("Compartments", { exact: true }).fill("office, has space")
  await next.click()
  await expect(error).toContainText("Compartment “has space” contains an unsupported character")
  await expect(form.getByLabel("Compartments", { exact: true })).toHaveAttribute("aria-invalid", "true")
  await expect(name).not.toHaveAttribute("aria-invalid", "true")

  await form.getByLabel("Compartments", { exact: true }).fill("office")
  await form.getByLabel(/Overlay address/).fill("10.30.0.9")
  await next.click()
  await expect(error).toHaveText("10.30.0.9 is outside the office range 10.20.0.0/24.")

  await form.getByLabel(/Overlay address/).fill("10.20.0.5")
  await next.click()
  await expect(error).toHaveText("10.20.0.5 is already in use in office. It can be reused in another sub-realm.")

  // Typing again clears the complaint, and a clean step moves on.
  await name.fill("gateway-10")
  await expect(error).toHaveCount(0)
  await form.getByLabel(/Overlay address/).fill("")
  await next.click()
  await expect(form.getByLabel(/Description/)).toBeVisible()
})

test("a genesis node asks for its public address and stream fallback instead of compartments", async ({ page }) => {
  const form = dialog(page, "Commission node")
  await realm(form, "guardian realm").check()
  await expect(form.locator("label").filter({ has: page.getByRole("radio", { name: /^guardian realm/ }) })).toContainText("Genesis")
  await form.getByRole("button", { name: "Next" }).click()
  await expect(form.getByLabel("Compartments", { exact: true })).toHaveCount(0)
  await form.getByLabel("Name", { exact: true }).fill("genesis-4")
  await form.getByRole("button", { name: "Next" }).click()
  await expect(form.getByRole("alert")).toHaveText("Enter the public address the genesis node will listen on.")
  await form.getByLabel("Public address", { exact: true }).fill("genesis-4.example.gov:4700")
  await form.getByRole("button", { name: "Next" }).click()
  // Stream fallback step (Step 3 of 5)
  await expect(form.getByLabel("Stream-fallback carriers")).toHaveValue("both")
  await expect(form).toContainText("tls://genesis-4.example.gov:443")
  await expect(form).toContainText("https://genesis-4.example.gov/anchor")
  await form.getByRole("button", { name: "Next" }).click()
  // Options step (Step 4 of 5)
  await form.getByRole("button", { name: "Next" }).click()
  await expect(form).toContainText("guardian realm · Genesis")
  await expect(form).toContainText("Seed · Relay")
  await expect(form).toContainText("TLS + HTTPS on :443 · self-signed · /anchor")
  await form.getByRole("button", { name: "Commission and sign" }).click()
  const manifest = dialog(page, "genesis-4 commissioned")
  await expect(manifest).toContainText("Signed from the guardian realm root")
  await expect(manifest).toContainText("sudo conflux seed --observe")
})

test("a forward-only gateway member skips overlay IPv4 and prints the gateway command", async ({ page }) => {
  const form = dialog(page, "Commission node")
  await form.getByRole("button", { name: "Next" }).click()
  await form.getByLabel("Name", { exact: true }).fill("exit-gw-1")
  await form.getByRole("radio", { name: /^Forward-only gateway/ }).check()
  await expect(form.getByLabel(/Overlay address/)).toHaveCount(0)
  await form.getByRole("checkbox", { name: "Offer internet exit" }).check()
  await form.getByRole("button", { name: "Next" }).click()
  await form.getByRole("button", { name: "Next" }).click()
  await expect(form).toContainText("Forward-only gateway · Internet exit")
  await expect(form).toContainText("None · gateway mode")

  const [sent] = await Promise.all([
    page.waitForRequest((r) => r.url().endsWith("/nodes") && r.method() === "POST"),
    form.getByRole("button", { name: "Commission and sign" }).click(),
  ])
  expect(sent.postDataJSON()).toMatchObject({ name: "exit-gw-1", gateway: true, exit: true })
  expect(sent.postDataJSON()).not.toHaveProperty("address")

  const manifest = dialog(page, "exit-gw-1 commissioned")
  await expect(manifest).toContainText("sudo conflux up --serve-exit --gateway --observe")
})

test("a manager edits stream fallback inline on a genesis node and deletes a revoked node", async ({ page }) => {
  await dialog(page, "Commission node").getByRole("button", { name: "Cancel" }).click()
  await expectNoOverlay(page)

  // Edit stream fallback inline on genesis-1.
  await page.getByRole("button", { name: "Open genesis-1" }).click()
  const sheet = page.getByRole("dialog", { name: "genesis-1", exact: true })
  await expect(sheet).toContainText("Seed · Relay")
  await expect(sheet).toContainText("TLS + HTTPS on :443 · self-signed · /anchor")
  await sheet.getByRole("button", { name: "Edit stream fallback" }).click()
  await sheet.getByLabel("Stream-fallback carriers").selectOption("https")
  await sheet.getByLabel("TCP port").fill("8443")
  await sheet.getByLabel("HTTPS path").fill("/stream")
  await sheet.getByRole("button", { name: "Save" }).click()
  await expect(sheet).toContainText("HTTPS on :8443 · self-signed · /stream")
  await sheet.getByRole("button", { name: "Close" }).click()

  // Delete a revoked (retired) node permanently from its sheet footer.
  await page.getByRole("tab", { name: /^Revoked/ }).click()
  await page.getByRole("button", { name: "Open rugged-05" }).click()
  const revokedSheet = page.getByRole("dialog", { name: "rugged-05", exact: true })
  await revokedSheet.getByRole("button", { name: "Delete node" }).click()
  const confirm = dialog(page, "Delete rugged-05?")
  await confirm.getByLabel(/Type rugged-05 to confirm/).fill("rugged-05")
  await confirm.getByRole("button", { name: "Delete node" }).click()
  await expectNoOverlay(page)
  await expect(page.getByRole("button", { name: "Open rugged-05" })).toHaveCount(0)
})

test("observe traffic is on unless unticked, and the machine is brought up as it says", async ({ page }) => {
  const form = dialog(page, "Commission node")
  await form.getByRole("button", { name: "Next" }).click()
  await form.getByLabel("Name", { exact: true }).fill("kiosk-1")
  await form.getByRole("button", { name: "Next" }).click()
  // Still the API's `flows`: one switch for flow records and the PQC inventory.
  const observe = form.getByRole("checkbox", { name: "Observe traffic" })
  await expect(observe).toBeChecked()
  await expect(form.getByText("Auditors see its connections, traffic volume and quantum risk, never the content.")).toBeVisible()
  await observe.uncheck()
  await form.getByRole("button", { name: "Next" }).click()
  const observeDef = form.getByRole("definition").filter({
    has: page.getByRole("button", { name: "Change observe traffic", exact: true }),
  })
  await expect(observeDef).toHaveText(/^Off\s*Change$/)

  const [sent] = await Promise.all([
    page.waitForRequest((r) => r.url().endsWith("/nodes") && r.method() === "POST"),
    form.getByRole("button", { name: "Commission and sign" }).click(),
  ])
  expect(sent.postDataJSON()).toMatchObject({ name: "kiosk-1", flows: false })
  const manifest = dialog(page, "kiosk-1 commissioned")
  await expect(manifest).toContainText("sudo conflux up")
  await expect(manifest).not.toContainText("--observe")
})

test("cancel commissions nothing", async ({ page }) => {
  const form = dialog(page, "Commission node")
  await form.getByRole("button", { name: "Next" }).click()
  await form.getByLabel("Name", { exact: true }).fill("never-made")
  await form.getByRole("button", { name: "Cancel" }).click()
  await expectNoOverlay(page)
  await expect(page.getByRole("tab", { name: "All 18" })).toBeVisible()
})
