import { readFile } from "node:fs/promises"

import type { Page } from "@playwright/test"

import { asRole, cliMode, dialog, expect, expectRefusal, holdAnswers, nodeSheet, tableRows, test, toast } from "./fixtures"

const card = (page: Page, title: string) =>
  page.locator("[data-slot=card]").filter({ has: page.getByText(title, { exact: true }) })

/**
 * Realm control in the console: an admin blocks and unblocks a machine and
 * moves it between compartments, a manager changes what it serves, all through
 * its realm's admin node; the realm says what is in force, and every action is
 * on record. The fixture backend holds each to the API's rules.
 */

test("an admin blocks a node from its sheet, saying why, and the realm lists it", async ({ page }) => {
  await page.goto("/protect/nodes")
  await page.getByRole("button", { name: "Open ws-ops-02" }).click()
  const sheet = nodeSheet(page, "ws-ops-02")
  // Whether its realm lets it in is on the sheet's Access tab, with the record of it.
  await sheet.getByRole("tab", { name: "Access" }).click()
  await expect(sheet.getByRole("definition").filter({ hasText: "Not blocked" })).toBeVisible()
  await sheet.getByRole("button", { name: "Block node", exact: true }).click()

  const form = dialog(page, "Block ws-ops-02?")
  await expect(form).toContainText("is not stopped or notified")
  await form.getByRole("button", { name: "Block ws-ops-02" }).click()
  await expect(form.getByRole("alert")).toContainText("Enter a reason")

  await form.getByLabel("Reason").fill("Laptop left in a taxi")
  await form.getByLabel("Duration").selectOption("1 day")
  await form.getByRole("button", { name: "Block ws-ops-02" }).click()

  await expect(toast(page, /ws-ops-02 blocked · reached \d+ members/)).toBeVisible()
  await expect(form).toBeHidden()
  // Its state says so in the sheet's header, and its Access tab says why and until when.
  await expect(sheet.getByRole("heading", { name: "ws-ops-02" }).locator("..").getByText("Blocked", { exact: true })).toBeVisible()
  await expect(sheet.getByRole("tabpanel", { name: "Access" }).getByText("Blocked", { exact: true })).toBeVisible()
  await expect(sheet).toContainText("“Laptop left in a taxi”")
  await expect(sheet.getByRole("button", { name: "Unblock" })).toBeVisible()
  // The record on its Access tab has it, newest first.
  await expect(sheet.getByRole("region", { name: "Control activity" }).getByRole("listitem").first()).toContainText(
    "r.okafor blocked · Done"
  )
  await page.keyboard.press("Escape")

  const filters = page.getByRole("tablist", { name: "Filter nodes" })
  await filters.getByRole("tab", { name: "Blocked 2" }).click()
  await expect(tableRows(page)).toHaveCount(2)
  await expect(tableRows(page).filter({ hasText: "ws-ops-02" })).toContainText("Blocked")

  await page.goto("/protect/realms/office")
  const blocks = page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: /^Blocks( in force)?$/ }) })
  await expect(blocks).toContainText("ws-ops-02")
  await expect(blocks).toContainText("“Laptop left in a taxi”")
})

test("unblocking from the realm lets the machine back in", async ({ page }) => {
  await page.goto("/protect/realms/field")
  const blocks = page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: /^Blocks( in force)?$/ }) })
  await expect(blocks).toContainText("rugged-05")
  await blocks.getByRole("button", { name: "Unblock" }).click()

  const confirm = dialog(page, "Unblock rugged-05?")
  await expect(confirm).toContainText("It is still revoked")
  await confirm.getByRole("button", { name: "Unblock rugged-05" }).click()

  await expect(toast(page, /rugged-05 unblocked/)).toBeVisible()
  await expect(blocks).toContainText("No nodes are blocked in field.")
})

test("revoking can block at once, rather than wait for the window", async ({ page }) => {
  await page.goto("/protect/nodes")
  await page.getByRole("button", { name: "Open ws-ops-03" }).click()
  const sheet = nodeSheet(page, "ws-ops-03")
  await sheet.getByRole("button", { name: "Revoke" }).click()

  const confirm = dialog(page, "Revoke ws-ops-03?")
  await confirm.getByRole("checkbox", { name: "Also block it now" }).check()
  await confirm.getByLabel(/to confirm/).fill("ws-ops-03")
  await confirm.getByRole("button", { name: "Revoke and block" }).click()

  await expect(toast(page, /ws-ops-03 revoked and blocked/)).toBeVisible()
  await expect(sheet.getByText("Revoked", { exact: true })).toBeVisible()
  await expect(sheet.getByText("Blocked", { exact: true })).toBeVisible()
  // Revoked, and still an admin's to unblock.
  await sheet.getByRole("tab", { name: "Access" }).click()
  await expect(sheet.getByRole("button", { name: "Unblock" })).toBeVisible()
  await expect(sheet.getByRole("button", { name: "Revoke" })).toHaveCount(0)
})

test("blocking a genesis node says what it is", async ({ page }) => {
  await page.goto("/protect/nodes")
  await page.getByRole("button", { name: "Open genesis-2" }).click()
  await nodeSheet(page, "genesis-2").getByRole("tab", { name: "Access" }).click()
  await nodeSheet(page, "genesis-2").getByRole("button", { name: "Block node", exact: true }).click()
  await expect(dialog(page, "Block genesis-2?")).toContainText("genesis-2 is a genesis node")
})

test("an action that lands after its dialog was closed leaves whatever is open now", async ({ page }) => {
  const release = await holdAnswers(page, "**/api/guardian/realms/*/nodes/*/block")
  await page.goto("/protect/nodes")
  await page.getByRole("button", { name: "Open ws-ops-02" }).click()
  const sheet = nodeSheet(page, "ws-ops-02")
  await sheet.getByRole("tab", { name: "Access" }).click()
  await sheet.getByRole("button", { name: "Block node", exact: true }).click()
  const form = dialog(page, "Block ws-ops-02?")
  await form.getByLabel("Reason").fill("Laptop left in a taxi")
  await form.getByRole("button", { name: "Block ws-ops-02" }).click()
  await page.keyboard.press("Escape")
  await expect(form).toBeHidden()

  await sheet.getByRole("button", { name: "Revoke" }).click()
  const revoke = dialog(page, "Revoke ws-ops-02?")
  await expect(revoke).toBeVisible()
  release()
  await expect(toast(page, /ws-ops-02 blocked/)).toBeVisible()
  await expect(revoke).toBeVisible()
})

test("every action is on record, newest first, for auditors", async ({ page }) => {
  await page.goto("/protect/realms/field")
  const activity = page.locator("[data-slot=card]").filter({ has: page.getByText("Control activity", { exact: true }) })
  await expect(activity).toContainText("r.okafor blocked rugged-05")
  await expect(activity).toContainText("“Revoked rugged-05” · reached 4")

  const blocks = page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: /^Blocks( in force)?$/ }) })
  await blocks.getByRole("button", { name: "Unblock" }).click()
  await dialog(page, "Unblock rugged-05?").getByRole("button", { name: "Unblock rugged-05" }).click()
  await expect(toast(page, /rugged-05 unblocked/)).toBeVisible()

  // The realm's page lists the latest; Access has the whole record.
  await expect(activity.getByRole("listitem").first()).toContainText("r.okafor unblocked rugged-05")
  await expect(activity.getByRole("listitem").first()).toContainText("Done")
})

test("an admin moves a node to other compartments in its sheet, and the sheet says where it sits", async ({ page }) => {
  await page.goto("/protect/nodes")
  await page.getByRole("button", { name: "Open ws-ops-02" }).click()
  const sheet = nodeSheet(page, "ws-ops-02")
  await expect(sheet).toContainText("office · as commissioned")
  const edit = sheet.getByRole("button", { name: "Edit compartments" })
  await edit.click()

  const form = sheet.getByRole("form", { name: "Edit compartments" })
  await expect(form.getByLabel("Compartments", { exact: true })).toHaveValue("office")
  await expect(form.getByLabel("Compartments", { exact: true })).toBeFocused()
  await form.getByLabel("Compartments", { exact: true }).fill("finance, has space")
  await form.getByRole("button", { name: "Move" }).click()
  await expect(form.getByRole("alert")).toContainText("Compartment “has space” contains an unsupported character")

  await form.getByLabel("Compartments", { exact: true }).fill("finance")
  await form.getByLabel("Compartments", { exact: true }).press("Enter")
  await expect(toast(page, /ws-ops-02 moved to finance/)).toBeVisible()
  await expect(form).toBeHidden()
  await expect(sheet).toContainText(/finance · moved/)
  await expect(edit).toBeFocused()

  // Back again: the commissioned set is a click away, and going back is a move like any other.
  await edit.click()
  await expect(form).toContainText("generation 1")
  await form.getByRole("button", { name: "Use commissioned set" }).click()
  await expect(form.getByLabel("Compartments", { exact: true })).toHaveValue("office")
  await form.getByRole("button", { name: "Move" }).click()
  await expect(toast(page, /ws-ops-02 moved to office/)).toBeVisible()
  await expect(sheet).toContainText(/office · moved/)
  await page.keyboard.press("Escape")

  // On record by how many and at what generation, never by name.
  await page.goto("/protect/realms/office")
  const activity = page.locator("[data-slot=card]").filter({ has: page.getByText("Control activity", { exact: true }) })
  await expect(activity.getByRole("listitem").first()).toContainText("r.okafor moved the compartments of ws-ops-02")
  await expect(activity.getByRole("listitem").first()).toContainText("1 compartment · generation 2")
  await expect(activity).not.toContainText("finance")
})

test("a gateway is given networks to serve in its sheet, and anchor's refusal is shown as it is", async ({ page }) => {
  await page.goto("/protect/nodes")
  await page.getByRole("button", { name: "Open gateway-1" }).click()
  const sheet = nodeSheet(page, "gateway-1")
  // Asking is an order to the machine, so nothing is asked until the operator edits.
  await expect(sheet).toContainText("Queried from gateway-1 when edited")
  await sheet.getByRole("button", { name: "Edit networks" }).click()

  const form = sheet.getByRole("form", { name: "Edit networks" })
  await expect(form).toContainText("192.168.20.0/24")
  await expect(form).toContainText("Node configuration")
  // A network the machine is not on: the whole list is refused, in anchor's words.
  expectRefusal(page, 409)
  await form.getByLabel("Serve").fill("192.168.20.0/24, 10.99.0.0/24")
  await form.getByRole("button", { name: "Serve these" }).click()
  await expect(form.getByRole("alert")).toContainText("not attached to that network: 10.99.0.0/24")

  await form.getByLabel("Serve").fill("eth1")
  await form.getByRole("button", { name: "Serve these" }).click()
  await expect(toast(page, "gateway-1 serves 192.168.20.0/24 to office.")).toBeVisible()
  await expect(form).toBeHidden()
  await expect(sheet.getByRole("definition").filter({ hasText: "192.168.20.0/24" })).toBeVisible()

  // Asked of the machine again on editing: the list is this console's now.
  await sheet.getByRole("button", { name: "Edit networks" }).click()
  await expect(form).toContainText("This console")
  await expect(form.getByLabel("Serve")).toHaveValue("eth1")
  await form.getByLabel("Serve").fill("")
  await expect(form.getByRole("button", { name: "Serve nothing" })).toBeVisible()
  // Escape leaves the edit, not the sheet; a second leaves the sheet.
  await page.keyboard.press("Escape")
  await expect(form).toBeHidden()
  await expect(sheet).toBeVisible()
  await page.keyboard.press("Escape")

  await page.goto("/protect/realms/office")
  const activity = page.locator("[data-slot=card]").filter({ has: page.getByText("Control activity", { exact: true }) })
  await expect(activity.getByRole("listitem").first()).toContainText("r.okafor set the networks served by gateway-1")
  await expect(activity.getByRole("listitem").first()).toContainText("serves 192.168.20.0/24")
})

test("a revoked node is neither moved nor given networks: it is blocked or left to lapse", async ({ page }) => {
  await page.goto("/protect/nodes")
  await page.getByRole("tablist", { name: "Filter nodes" }).getByRole("tab", { name: /^Revoked/ }).click()
  await page.getByRole("button", { name: "Open rugged-05" }).click()
  const sheet = nodeSheet(page, "rugged-05")
  await expect(sheet.getByRole("region", { name: "rugged-05 details" })).toContainText("Compartments")
  await expect(sheet.getByRole("button", { name: "Edit compartments" })).toHaveCount(0)
  await expect(sheet.getByRole("button", { name: "Edit networks" })).toHaveCount(0)
  await sheet.getByRole("tab", { name: "Access" }).click()
  await expect(sheet.getByRole("button", { name: "Unblock" })).toBeVisible()
})

test.describe("with console control off", () => {
  test.beforeEach(async ({ page }) => cliMode(page))

  test("the console acts on no machine, and says where to act from", async ({ page }) => {
    await page.goto("/protect/nodes")
    await page.getByRole("button", { name: "Open ws-ops-02" }).click()
    const sheet = nodeSheet(page, "ws-ops-02")
    await expect(sheet).toContainText("Console control is off on this guardian")
    await expect(sheet.getByRole("region", { name: "ws-ops-02 details" })).toContainText("office · as commissioned")
    for (const name of ["Edit compartments", "Edit networks"]) await expect(sheet.getByRole("button", { name, exact: true })).toHaveCount(0)
    await sheet.getByRole("tab", { name: "Access" }).click()
    await expect(sheet.getByRole("definition").filter({ hasText: "Not blocked" })).toBeVisible()
    await expect(sheet.getByRole("button", { name: "Block node", exact: true })).toHaveCount(0)
    // Revoking is not realm control, and stays — without the block beside it.
    await sheet.getByRole("button", { name: "Revoke" }).click()
    await expect(dialog(page, "Revoke ws-ops-02?").getByRole("checkbox", { name: "Also block it now" })).toHaveCount(0)
    await page.keyboard.press("Escape")

    // What is in force is still shown; lifting it is the CLI's.
    await page.goto("/protect/realms/field")
    await expect(card(page, "Blocks")).toContainText("rugged-05")
    await expect(card(page, "Blocks").getByRole("button", { name: "Unblock" })).toHaveCount(0)
  })

  test("an admin issues a control credential, and is handed a conflux manifest and how to use it", async ({ page }) => {
    await page.goto("/protect/realms/office")
    await card(page, "Control from the CLI").getByRole("button", { name: "Issue control credential" }).click()

    const form = dialog(page, "Control credential for office")
    await form.getByRole("button", { name: "Next" }).click()
    await expect(form.getByRole("alert")).toContainText("Select at least one permission")
    await form.getByRole("checkbox", { name: "Block" }).check()
    await form.getByRole("button", { name: "Next" }).click()
    await form.getByLabel("Validity", { exact: true }).selectOption("4 hours")
    await form.getByRole("button", { name: "Next" }).click()
    await expect(form.getByRole("definition").filter({ hasText: "4 hours" })).toBeVisible()
    await form.getByRole("button", { name: "Issue credential" }).click()

    const shown = dialog(page, "Control credential issued for office")
    await expect(shown).toContainText("Shown once.")
    await expect(shown).toContainText(/AnchorID\s*anchor[a-z0-9]{52}/)
    await expect(shown).toContainText(/guardian-cli-[0-9a-f]{32} · isolated/)
    await expect(shown).toContainText("sudo conflux enrol --manifest office-control.b64 && rm office-control.b64")
    await expect(shown).toContainText("sudo conflux up --no-ipv4")
    await expect(shown).toContainText("sudo conflux connect -to")
    await expect(shown).toContainText("sudo conflux block -target")
    await expect(shown).toContainText("sudo conflux uninstall --yes")
    await expect(shown).not.toContainText("conflux subnets")
    await expect(shown).not.toContainText("anchorctl")

    // The file is what conflux enrol reads: anchor's fields in a compartment of
    // its own, relaying for nobody, and nothing to renew with — it lapses.
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      shown.getByRole("button", { name: "Download office-control.b64" }).click(),
    ])
    expect(download.suggestedFilename()).toBe("office-control.b64")
    const doc = JSON.parse(Buffer.from(await readFile((await download.path())!, "utf8"), "base64").toString()) as Record<
      string,
      unknown
    >
    expect(doc).toMatchObject({ formatVersion: 1, kind: "anchor", relay: false, useExit: false })
    expect(doc.taints).toEqual([expect.stringMatching(/^guardian-cli-[0-9a-f]{32}$/)])
    for (const field of ["renewalUrl", "renewalAuth", "renewalSecret", "ipv4", "export"]) expect(doc).not.toHaveProperty(field)

    await shown.getByRole("button", { name: "Done" }).click()
    await expect(shown).toBeHidden()

    // On record, by whom and for which anchor; never the credential itself.
    const activity = card(page, "Control activity")
    await expect(activity.getByRole("listitem").first()).toContainText("r.okafor issued a control credential")
    await expect(activity.getByRole("listitem").first()).toContainText("block for ")
    await expect(activity.getByRole("listitem").first()).toContainText("· 4 h")
  })

  test("a manager is offered only the permissions a manager may grant", async ({ page }) => {
    await asRole(page, "manager")
    await page.goto("/protect/realms/office")
    await card(page, "Control from the CLI").getByRole("button", { name: "Issue control credential" }).click()
    const form = dialog(page, "Control credential for office")
    await expect(form.getByRole("checkbox", { name: "Networks" })).toBeEnabled()
    // Block, compartments, policy and data are an admin's: absent, not disabled.
    await expect(form.getByRole("checkbox")).toHaveCount(1)
    await expect(form).not.toContainText("requires the Admin role")
  })

  test("a credential that lands after its dialog was closed is never shown", async ({ page }) => {
    const release = await holdAnswers(page, "**/api/guardian/realms/*/control-credentials")
    await page.goto("/protect/realms/office")
    const issue = card(page, "Control from the CLI").getByRole("button", { name: "Issue control credential" })
    await issue.click()
    const form = dialog(page, "Control credential for office")
    await form.getByRole("checkbox", { name: "Block" }).check()
    await form.getByRole("button", { name: "Next" }).click()
    await form.getByRole("button", { name: "Next" }).click()
    await form.getByRole("button", { name: "Issue credential" }).click()
    await expect(form.getByRole("button", { name: "Signing…" })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(form).toBeHidden()

    // Opened again before the first answer lands: it asks afresh, and the late
    // answer is dropped rather than shown here.
    await issue.click()
    await expect(form.getByRole("checkbox", { name: "Block" })).not.toBeChecked()
    release()
    // Behind the open dialog, so read as the page holds it.
    await expect(card(page, "Control activity").locator("li").first()).toContainText("issued a control credential")
    await expect(form).toBeVisible()
    await expect(dialog(page, "Control credential issued for office")).toHaveCount(0)
  })
})

/**
 * office's control record as a long one, as the API pages it: the newest two
 * hundred actions, then the older ones on a page of their own. One node's
 * alone (`?node=`) is its own two hundred, then its older ones.
 */
async function longRecord(page: Page) {
  const action = (i: number, nodeId: string) => ({
    id: `long-${nodeId}-${i}`,
    at: new Date(Date.UTC(2026, 8, 22, 12) - i * 60_000).toISOString(),
    actor: "r.okafor",
    nodeId,
    action: "blocked",
    outcome: "done",
    details: { reason: "drill", notAfter: null, reached: 5 },
    message: null,
    sourceAddr: "10.4.0.12",
  })
  const older = {
    id: "long-older",
    at: "2026-09-01T09:00:00.000Z",
    actor: "m.hale",
    nodeId: "n-ws-ops-02",
    action: "subnets-set",
    outcome: "done",
    details: { offered: ["192.168.30.0/24"], withheld: [] },
    message: null,
    sourceAddr: "10.4.0.12",
  }
  await page.route(
    (url) => url.pathname === "/api/guardian/realms/office/control-events",
    (route) => {
      const q = new URL(route.request().url()).searchParams
      const node = q.get("node") ?? "n-ws-ops-01"
      if (q.get("cursor") === "older") return route.fulfill({ json: { items: [older], next: null } })
      return route.fulfill({ json: { items: Array.from({ length: 200 }, (_, i) => action(i, node)), next: "older" } })
    }
  )
}

test.describe("a long control record", () => {
  test("is read a page at a time on Access, and none is said only once there is no more", async ({ page }) => {
    await longRecord(page)
    await page.goto("/protect/access?realm=office")
    const networks = card(page, "Networks served")
    // Two hundred blocks and no network set yet: older entries, not "none".
    await expect(networks.getByText("Older entries are available.")).toBeVisible()
    await expect(networks).not.toContainText("None set from this guardian")
    const activity = card(page, "Control activity")
    await expect(activity.getByText("Older entries are available.")).toBeVisible()

    await activity.getByRole("button", { name: "Load older" }).click()
    await expect(networks).toContainText("192.168.30.0/24")
    await expect(activity.getByRole("button", { name: "Load older" })).toHaveCount(0)
    await activity.getByRole("searchbox", { name: "Search control activity" }).fill("m.hale")
    await expect(activity).toContainText("set the networks served by")
  })

  test("a node's sheet reads that node's alone, a page at a time", async ({ page }) => {
    await longRecord(page)
    await page.goto("/protect/nodes")
    await page.getByRole("button", { name: "Open ws-ops-02" }).click()
    const sheet = nodeSheet(page, "ws-ops-02")
    await sheet.getByRole("tab", { name: "Access" }).click()
    const record = sheet.getByRole("tabpanel", { name: "Access" })
    await expect(record.getByText("Older actions are available.")).toBeVisible()
    await expect(record.locator("li")).toHaveCount(200)
    await record.getByRole("button", { name: "Load older" }).click()
    await expect(record).toContainText("m.hale")
    await expect(record.getByRole("button", { name: "Load older" })).toHaveCount(0)
  })
})

test.describe("soft quarantine and incident-response orders", () => {
  test("an admin soft-quarantines a node without logging raw taint names, sees it on realm and access pages, and lifts it", async ({
    page,
  }) => {
    await page.goto("/protect/nodes")
    await page.getByRole("button", { name: "Open ws-ops-02" }).click()
    const sheet = nodeSheet(page, "ws-ops-02")
    await sheet.getByRole("tab", { name: "Access" }).click()
    await expect(sheet.getByText("Not quarantined", { exact: true })).toBeVisible()
    await sheet.getByRole("button", { name: "Quarantine", exact: true }).click()

    const form = dialog(page, "Quarantine ws-ops-02?")
    await form.getByRole("button", { name: "Quarantine ws-ops-02" }).click()
    await expect(form.getByRole("alert")).toContainText("Enter a reason")

    await form.getByLabel("Reason").fill("Suspected beacon")
    await form.getByLabel("Duration").selectOption("30 minutes")
    await form.getByLabel("Allow CIDR prefixes (optional)").fill("::ffff:10.0.0.1/128")
    await form.getByRole("button", { name: "Quarantine ws-ops-02" }).click()
    await expect(form.getByRole("alert")).toContainText("Invalid CIDR prefix")

    await form.getByLabel("Allow CIDR prefixes (optional)").fill("10.20.0.0/16")
    await form.getByLabel("Allow compartments (optional)").fill("soc-secret")
    await form.getByRole("button", { name: "Quarantine ws-ops-02" }).click()

    await expect(toast(page, /ws-ops-02 quarantined · reached \d+ members/)).toBeVisible()
    await expect(form).toBeHidden()
    await expect(sheet.getByRole("tabpanel", { name: "Access" }).getByText("Quarantined", { exact: true })).toBeVisible()
    await expect(sheet.getByRole("region", { name: "Control activity" }).getByRole("listitem").first()).toContainText(
      "r.okafor quarantined · Done"
    )
    await expect(sheet.getByRole("region", { name: "Control activity" })).not.toContainText("soc-secret")
    await page.keyboard.press("Escape")

    await page.goto("/protect/realms/office")
    const qCard = card(page, "Quarantines")
    await expect(qCard).toContainText("ws-ops-02")
    await expect(qCard).toContainText("1 compartment")

    await page.goto("/protect/access?realm=office")
    const accessQ = card(page, "Quarantines in force")
    await expect(accessQ).toContainText("ws-ops-02")
    await expect(card(page, "Control activity")).not.toContainText("soc-secret")
    await accessQ.getByRole("button", { name: "Unquarantine" }).click()

    const confirm = dialog(page, "Lift quarantine on ws-ops-02?")
    await confirm.getByRole("button", { name: "Unquarantine ws-ops-02" }).click()
    await expect(toast(page, /ws-ops-02 unquarantined/)).toBeVisible()
    await expect(accessQ).toContainText("No nodes are quarantined in office.")
  })

  test("an admin sends kill-flows and rekey orders from a node sheet", async ({ page }) => {
    await page.goto("/protect/nodes")
    await page.getByRole("button", { name: "Open ws-ops-02" }).click()
    const sheet = nodeSheet(page, "ws-ops-02")
    await sheet.getByRole("tab", { name: "Access" }).click()

    await sheet.getByRole("button", { name: "Kill flows" }).click()
    const kill = dialog(page, "Kill active flows on ws-ops-02?")
    await kill.getByLabel("IP protocol (0–255)").fill("6")
    await kill.getByLabel("Destination port").fill("443")
    await kill.getByRole("button", { name: "Kill flows" }).click()
    await expect(toast(page, /Killed 3 flows on ws-ops-02/)).toBeVisible()
    await expect(sheet.getByRole("region", { name: "Control activity" }).getByRole("listitem").first()).toContainText(
      "r.okafor killed flows on · Done"
    )

    await sheet.getByRole("button", { name: "Rekey" }).click()
    const rekey = dialog(page, "Rekey ws-ops-02?")
    await rekey.getByRole("button", { name: "Rekey ws-ops-02" }).click()
    await expect(toast(page, /Rekeyed ws-ops-02/)).toBeVisible()
    await expect(sheet.getByRole("region", { name: "Control activity" }).getByRole("listitem").first()).toContainText(
      "r.okafor rekeyed · Done"
    )
  })

  test("snapshot works in CLI mode while policy orders are hidden", async ({ page }) => {
    await cliMode(page)
    await page.goto("/protect/nodes")
    await page.getByRole("button", { name: "Open ws-ops-02" }).click()
    const sheet = nodeSheet(page, "ws-ops-02")
    await sheet.getByRole("tab", { name: "Access" }).click()
    await expect(sheet.getByRole("button", { name: "Quarantine", exact: true })).toHaveCount(0)
    await expect(sheet.getByRole("button", { name: "Kill flows", exact: true })).toHaveCount(0)
    await expect(sheet.getByRole("button", { name: "Rekey", exact: true })).toHaveCount(0)

    await sheet.getByRole("button", { name: "Snapshot" }).click()
    const snap = dialog(page, "Collect snapshot from ws-ops-02")
    await snap.getByRole("button", { name: "Collect snapshot" }).click()
    await expect(snap).toContainText("Observer running")
    await expect(snap).toContainText("X25519MLKEM768")
    await snap.getByRole("button", { name: /Show CBOM payload/ }).click()
    await expect(snap.locator("pre")).toContainText("CycloneDX")
    await expect(snap.getByRole("button", { name: "Copy CBOM" })).toBeVisible()
    await snap.locator("[data-slot=dialog-footer]").getByRole("button", { name: "Close" }).click()
    await expect(snap).toBeHidden()
  })

  test("managers see Snapshot on the Access tab while policy orders stay hidden", async ({ page }) => {
    await asRole(page, "manager")
    await page.goto("/protect/nodes")
    await page.getByRole("button", { name: "Open ws-ops-02" }).click()
    const sheet = nodeSheet(page, "ws-ops-02")
    await sheet.getByRole("tab", { name: "Access" }).click()
    await expect(sheet.getByRole("button", { name: "Snapshot", exact: true })).toBeVisible()
    await expect(sheet.getByRole("button", { name: "Quarantine", exact: true })).toHaveCount(0)
    await expect(sheet.getByRole("button", { name: "Kill flows", exact: true })).toHaveCount(0)
    await expect(sheet.getByRole("button", { name: "Rekey", exact: true })).toHaveCount(0)
  })

  test("incident-response controls and snapshot API are refused for user-only operators", async ({ page }) => {
    await asRole(page, "user")
    await page.goto("/protect/nodes")
    await page.getByRole("button", { name: "Open gateway-1" }).click()
    const sheet = nodeSheet(page, "gateway-1")
    await expect(sheet.getByRole("tab", { name: "Access" })).toHaveCount(0)
    await expect(sheet.getByRole("button", { name: "Snapshot", exact: true })).toHaveCount(0)
    const origin = new URL(page.url()).origin
    const res = await page.request.post("/api/guardian/realms/office/nodes/n-gateway-1/snapshot", {
      headers: { origin },
      data: {},
    })
    expect(res.status()).toBe(403)
  })
})
