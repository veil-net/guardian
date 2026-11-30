import { readFile } from "node:fs/promises"

import {
  asRole,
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
  await expect(page.getByRole("tab", { name: "All 20" })).toBeVisible()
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

test("a genesis node asks for its public address instead of compartments", async ({ page }) => {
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
  await form.getByRole("button", { name: "Next" }).click()
  await expect(form).toContainText("guardian realm · Genesis")
  await form.getByRole("button", { name: "Commission and sign" }).click()
  await expect(dialog(page, "genesis-4 commissioned")).toContainText("Signed from the guardian realm root")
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
  await expect(form.getByRole("definition").filter({ hasText: /^Off\s*Change$/ })).toBeVisible()

  const [sent] = await Promise.all([
    page.waitForRequest((r) => r.url().endsWith("/nodes") && r.method() === "POST"),
    form.getByRole("button", { name: "Commission and sign" }).click(),
  ])
  expect(sent.postDataJSON()).toMatchObject({ name: "kiosk-1", flows: false })
  const manifest = dialog(page, "kiosk-1 commissioned")
  await expect(manifest).toContainText("sudo conflux up")
  await expect(manifest).not.toContainText("--observe")
})

test.describe("a phone", () => {
  /** The Options step of a node in a sub-realm, where the device is chosen. */
  async function toOptions(form: import("@playwright/test").Locator, sub: string, name: string) {
    await realm(form, sub).check()
    await form.getByRole("button", { name: "Next" }).click()
    await form.getByLabel("Name", { exact: true }).fill(name)
    await form.getByRole("button", { name: "Next" }).click()
    await expect(form.getByText("Step 3 of 4")).toBeVisible()
  }

  /** The manifest the dialog hands over as a file, read as the document it is. */
  async function documentOf(page: import("@playwright/test").Page, manifest: import("@playwright/test").Locator, name: string) {
    const [download] = await Promise.all([page.waitForEvent("download"), manifest.getByRole("button", { name: `Download ${name}.b64` }).click()])
    return JSON.parse(Buffer.from(await readFile((await download.path())!, "utf8"), "base64").toString()) as Record<string, unknown>
  }

  test("is commissioned as one into a sub-realm, and its manifest is handed over as a QR code or a file", async ({ page, expectAccessible }) => {
    const form = dialog(page, "Commission node")
    await toOptions(form, "field", "phone-ben")

    // A computer unless said, observing: the flow as it has always been.
    const device = form.getByRole("group", { name: "Device" })
    const observe = form.getByRole("checkbox", { name: "Observe traffic" })
    await expect(device.getByRole("radio", { name: /^Computer/ })).toBeChecked()
    await expect(device).toContainText("A server, gateway, workstation or container running conflux.")
    await expect(observe).toBeChecked()
    await expect(form.getByRole("checkbox", { name: "Send telemetry" })).toHaveCount(0)

    await device.getByRole("radio", { name: /^Phone/ }).check()
    await expect(device).toContainText("A phone running KyberSpace.")
    // A phone's observer cannot yet run beside its tunnel: off unless asked for. Its telemetry is on unless turned off.
    await expect(observe).not.toBeChecked()
    await expect(observe).toBeEnabled()
    await expect(form.getByText("A phone’s observer cannot yet run beside its tunnel. Tick it only for a KyberSpace build that can.")).toBeVisible()
    await expect(form.getByRole("checkbox", { name: "Send telemetry" })).toBeChecked()
    await expectAccessible("[data-slot=dialog-content]")

    // Still four steps, and the review states the device.
    await form.getByRole("button", { name: "Next" }).click()
    await expect(form.getByText("Step 4 of 4")).toBeVisible()
    await expect(form).toContainText("field · Member")
    await expect(form.getByRole("definition").filter({ hasText: "Phone · runs KyberSpace" })).toBeVisible()
    await expect(form.getByRole("definition").filter({ hasText: /^On\s*Change$/ })).toBeVisible()
    await form.getByRole("button", { name: "Change device" }).click()
    await expect(device.getByRole("radio", { name: /^Phone/ })).toBeChecked()
    await form.getByRole("button", { name: "Next" }).click()

    const [sent] = await Promise.all([
      page.waitForRequest((r) => r.url().endsWith("/nodes") && r.method() === "POST"),
      form.getByRole("button", { name: "Commission and sign" }).click(),
    ])
    const body = sent.postDataJSON() as Record<string, unknown>
    expect(body).toMatchObject({ name: "phone-ben", kind: "phone", flows: false, taints: ["field"] })
    expect(body).not.toHaveProperty("exports")

    // Its manifest: two steps, no conflux build to pick and nothing to install.
    const manifest = dialog(page, "phone-ben commissioned")
    await expect(manifest).toContainText("Signed from the field sub-realm root · valid 90 days.")
    await expect(manifest).toContainText("Shown once.")
    await expect(manifest.getByRole("region", { name: "Hand it to the phone" })).toBeVisible()
    await expect(manifest.getByRole("region", { name: "Load it in KyberSpace" })).toContainText(
      "On the phone, open KyberSpace, go to Kyber Veil › Your servers, and scan the code or load the file."
    )
    await expect(manifest).toContainText("The phone then starts, renews automatically against this guardian, and keeps 10.30.0.2.")
    await expect(manifest.getByRole("region", { name: "Get conflux" })).toHaveCount(0)
    await expect(manifest.getByRole("combobox", { name: "Platform" })).toHaveCount(0)
    await expect(manifest).not.toContainText("conflux")
    await expect(manifest).not.toContainText("renewalUrl")
    await expect(manifest).toContainText("The code works once, for ten minutes. If it reads Collected before your phone scanned it, revoke the node.")

    // The file, exactly as any node's: a phone's says it relays for nobody, and exports its readings without flow records.
    const doc = await documentOf(page, manifest, "phone-ben")
    expect(doc).toMatchObject({ formatVersion: 1, kind: "anchor", renewalAuth: "node-secret", ipv4: "10.30.0.2/22", taints: ["field"], relay: false })
    expect(doc.export).toMatchObject({ enabled: true, metrics: true, flows: false })

    // The QR code: a link issued on asking, answered once and kept by nothing.
    let scanned = false
    await page.route("**/api/guardian/realms/field/nodes/*/manifest-links/*", async (route) => {
      if (!scanned) return route.fallback()
      const response = await route.fetch()
      await route.fulfill({
        response,
        json: { ...((await response.json()) as object), state: "collected", usedAt: "2026-09-23T05:50:00.000Z", usedFrom: "100.64.12.77" },
      })
    })
    const [issued] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith("/manifest-links") && r.request().method() === "POST"),
      manifest.getByRole("button", { name: "Show QR code" }).click(),
    ])
    expect(issued.headers()["cache-control"]).toBe("no-store")
    const link = (await issued.json()) as { url: string; state: string }
    expect(link.state).toBe("pending")
    expect(link.url).toMatch(/^https:\/\/guardian\.example\.gov\/nodes\/([^/#.]+)\/manifest#\1\.[A-Za-z0-9_-]{43}$/)
    const code = manifest.getByRole("img", { name: "QR code for phone-ben's manifest link" })
    await expect(code).toBeVisible()
    await expect(manifest.getByRole("status").filter({ hasText: "Waiting for the phone" })).toBeVisible()
    await expect(manifest).toContainText("Expires in 10:00")
    // Dark on light, whatever the theme: a camera reads no other.
    await expect(code.locator("path").first()).toHaveAttribute("fill", "#ffffff")
    await expect(code.locator("path").last()).toHaveAttribute("fill", "#000000")
    // Drawn, never written: not in the dialog's words, nor in the address.
    await expect(manifest).not.toContainText("manifest#")
    await expect(manifest).not.toContainText(link.url.split("#")[1])
    expect(page.url()).not.toContain("manifest")
    await expectAccessible("[data-slot=dialog-content]")

    // The phone collects it: the panel's own read says when, and from where, and the spent code goes.
    scanned = true
    // Asked again every few seconds while it is pending: the next answer is the phone's.
    const collected = manifest.getByRole("status").filter({ hasText: "Collected" })
    await expect(collected).toContainText("23 Sep 05:50 from 100.64.12.77", { timeout: 10_000 })
    await expect(code).toHaveCount(0)

    // Issuing one is on the node's record, without the link.
    await manifest.getByRole("button", { name: "Done" }).click()
    await expectNoOverlay(page)
    await page.getByRole("searchbox", { name: "Search nodes" }).fill("phone-ben")
    await expect(tableRows(page)).toHaveCount(1)
    await expect(tableRows(page)).toContainText("Away")
    await page.getByRole("button", { name: "Open phone-ben" }).click()
    const sheet = nodeSheet(page, "phone-ben")
    await sheet.getByRole("tab", { name: "Access" }).click()
    await expect(sheet).toContainText("r.okafor issued a manifest link for")
    await expect(sheet).toContainText("single use · expires 23 Sep 05:58")
    await expect(sheet).not.toContainText("manifest#")
  })

  test("a code that ran out says so, and a new one takes its place", async ({ page }) => {
    await dialog(page, "Commission node").getByRole("button", { name: "Cancel" }).click()
    await page.getByRole("searchbox", { name: "Search nodes" }).fill("phone-ana")
    await page.getByRole("button", { name: "Open phone-ana" }).click()
    await nodeSheet(page, "phone-ana").getByRole("button", { name: "Download manifest again" }).click()
    const manifest = dialog(page, "Manifest for phone-ana")
    const code = manifest.getByRole("img", { name: "QR code for phone-ana's manifest link" })

    const [issued] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith("/manifest-links") && r.request().method() === "POST"),
      manifest.getByRole("button", { name: "Show QR code" }).click(),
    ])
    const first = ((await issued.json()) as { id: string }).id
    await expect(code).toBeVisible()
    // Its ten minutes pass, by the API's clock: the first link's status alone.
    await page.route(`**/api/guardian/realms/field/nodes/n-phone-ana/manifest-links/${first}`, async (route) => {
      const response = await route.fetch()
      await route.fulfill({ response, json: { ...((await response.json()) as object), state: "expired" } })
    })
    await expect(manifest.getByRole("status").filter({ hasText: "Expired" })).toContainText("The phone did not collect it.", { timeout: 10_000 })
    await expect(code).toHaveCount(0)

    await manifest.getByRole("button", { name: "New code" }).click()
    await expect(code).toBeVisible()
    await expect(manifest.getByRole("status").filter({ hasText: "Waiting for the phone" })).toBeVisible()
    await expect(manifest.getByRole("button", { name: "New code" })).toHaveCount(0)
  })

  test("with Send telemetry off sends no export block, and observes nothing", async ({ page }) => {
    const form = dialog(page, "Commission node")
    await toOptions(form, "office", "phone-cy")
    await form.getByRole("group", { name: "Device" }).getByRole("radio", { name: /^Phone/ }).check()
    const observe = form.getByRole("checkbox", { name: "Observe traffic" })
    const telemetry = form.getByRole("checkbox", { name: "Send telemetry" })
    await observe.check()
    await expect(observe).toBeChecked()
    // Flow records travel with telemetry: without it there are none to ask for.
    await telemetry.uncheck()
    await expect(observe).not.toBeChecked()
    await expect(observe).toBeDisabled()
    await expect(form.getByText("Off while Send telemetry is off: flow records travel with telemetry.")).toBeVisible()
    await form.getByRole("button", { name: "Next" }).click()
    await expect(form.getByRole("definition").filter({ hasText: "Off · no export block in its manifest" })).toBeVisible()

    const [sent] = await Promise.all([
      page.waitForRequest((r) => r.url().endsWith("/nodes") && r.method() === "POST"),
      form.getByRole("button", { name: "Commission and sign" }).click(),
    ])
    expect(sent.postDataJSON()).toMatchObject({ name: "phone-cy", kind: "phone", exports: false, flows: false })
    const manifest = dialog(page, "phone-cy commissioned")
    const doc = await documentOf(page, manifest, "phone-cy")
    expect(doc).toMatchObject({ relay: false, ipv4: "10.20.0.2/24" })
    expect(doc).not.toHaveProperty("export")
  })

  test("asked to observe, sends flows on with its telemetry", async ({ page }) => {
    const form = dialog(page, "Commission node")
    await toOptions(form, "office", "phone-di")
    await form.getByRole("group", { name: "Device" }).getByRole("radio", { name: /^Phone/ }).check()
    await form.getByRole("checkbox", { name: "Observe traffic" }).check()
    await form.getByRole("button", { name: "Next" }).click()
    const [sent] = await Promise.all([
      page.waitForRequest((r) => r.url().endsWith("/nodes") && r.method() === "POST"),
      form.getByRole("button", { name: "Commission and sign" }).click(),
    ])
    const body = sent.postDataJSON() as Record<string, unknown>
    expect(body).toMatchObject({ name: "phone-di", kind: "phone", flows: true })
    expect(body).not.toHaveProperty("exports")
    const doc = await documentOf(page, dialog(page, "phone-di commissioned"), "phone-di")
    expect(doc.export).toMatchObject({ flows: true })
  })

  test("the guardian realm takes none: no device is offered there, and one chosen before is put back", async ({ page }) => {
    const form = dialog(page, "Commission node")
    const next = form.getByRole("button", { name: "Next" })
    const back = form.getByRole("button", { name: "Back", exact: true })
    await toOptions(form, "office", "genesis-4")
    await form.getByRole("group", { name: "Device" }).getByRole("radio", { name: /^Phone/ }).check()
    await expect(form.getByRole("checkbox", { name: "Observe traffic" })).not.toBeChecked()

    await back.click()
    await back.click()
    await realm(form, "guardian realm").check()
    await next.click()
    await form.getByLabel("Public address", { exact: true }).fill("genesis-4.example.gov:4700")
    await next.click()
    // A genesis node is dialled by the whole tree: a computer, observing, as it is offered.
    await expect(form.getByText("Step 3 of 4")).toBeVisible()
    await expect(form.getByRole("group", { name: "Device" })).toHaveCount(0)
    await expect(form.getByRole("checkbox", { name: "Observe traffic" })).toBeChecked()
    await expect(form.getByRole("checkbox", { name: "Send telemetry" })).toHaveCount(0)
    await next.click()
    await expect(form.getByRole("term").filter({ hasText: "Device" })).toHaveCount(0)

    const [sent] = await Promise.all([
      page.waitForRequest((r) => r.url().endsWith("/nodes") && r.method() === "POST"),
      form.getByRole("button", { name: "Commission and sign" }).click(),
    ])
    const body = sent.postDataJSON() as Record<string, unknown>
    expect(body).toMatchObject({ name: "genesis-4", flows: true })
    expect(body).not.toHaveProperty("kind")
    expect(body).not.toHaveProperty("exports")
    await expect(dialog(page, "genesis-4 commissioned")).toContainText("sudo conflux up --observe")
  })

  test("the fixtures refuse of a phone what the API refuses", async ({ page, baseURL }) => {
    const origin = new URL(baseURL!).origin
    const commission = (realmId: string, data: Record<string, unknown>) =>
      page.request.post(`/api/guardian/realms/${realmId}/nodes`, { headers: { origin }, data })
    const refused = async (answer: import("@playwright/test").APIResponse, words: string) => {
      expect(answer.status()).toBe(400)
      expect(((await answer.json()) as { message: string }).message).toContain(words)
    }
    await refused(await commission("g", { name: "phone-g", kind: "phone", publicAddr: "phone.example.gov:4700" }), "A phone cannot be one: commission it into a sub-realm.")
    await refused(await commission("office", { name: "ws-quiet", exports: false }), "Only a phone can be commissioned without it.")
    await refused(await commission("office", { name: "phone-x", kind: "phone", exports: false, flows: true }), "Ask for one or the other.")

    // A link is a phone's alone, and its status the link's own.
    const link = await page.request.post("/api/guardian/realms/office/nodes/n-gateway-1/manifest-links", { headers: { origin } })
    await refused(link, "A manifest link is for a phone, which scans it.")
    expect((await page.request.get("/api/guardian/realms/field/nodes/n-phone-ana/manifest-links/none")).status()).toBe(404)

    // And of a role what the API refuses it: an auditor may not ask for one.
    await asRole(page, "auditor")
    expect((await page.request.post("/api/guardian/realms/field/nodes/n-phone-ana/manifest-links", { headers: { origin } })).status()).toBe(403)
  })
})

test("cancel commissions nothing", async ({ page }) => {
  const form = dialog(page, "Commission node")
  await form.getByRole("button", { name: "Next" }).click()
  await form.getByLabel("Name", { exact: true }).fill("never-made")
  await form.getByRole("button", { name: "Cancel" }).click()
  await expectNoOverlay(page)
  await expect(page.getByRole("tab", { name: "All 19" })).toBeVisible()
})
