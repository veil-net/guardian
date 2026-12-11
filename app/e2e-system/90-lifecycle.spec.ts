import { readFileSync } from "node:fs"

import type { Page } from "@playwright/test"

import { call } from "./support/bff"
import { eventually } from "./support/docker"
import { evidence, expect, test } from "./support/fixtures"
import { Machine } from "./support/machine"
import { load, node } from "./support/state"

/**
 * A machine's life after commissioning: a reboot, a rebuild from the same
 * manifest, revocation -- and a sub-realm that cannot be archived while
 * anything in it still runs.
 */

// Each test builds on the one before: after a failure, the rest are skipped.
test.describe.configure({ mode: "serial" })
const sheet = (page: Page, name: string) =>
  page.locator("[data-slot=sheet-content]").filter({ has: page.getByRole("heading", { name, exact: true }) })

const reachesWeb = (address: string) => () =>
  new Machine("client").run(["curl", "-fsS", "--max-time", "5", `http://${address}/`]).out.trim() === "web"

test("a machine comes back from a reboot as the same anchor, serving again", async () => {
  const web = new Machine("web")
  const before = web.status()!.anchorId
  await web.reboot()
  expect((await web.up()).anchorId).toBe(before)
  await eventually("client reaches web after its reboot", reachesWeb(node("web").address!), 120_000)
})

test("a machine rebuilt from its re-downloaded manifest is the same anchor at the same address", async ({ as }) => {
  const mgr = await as("mgr")
  await mgr.goto("/protect/nodes")
  await mgr.getByRole("button", { name: "Open web" }).click()
  await sheet(mgr, "web").getByRole("button", { name: "Download manifest again" }).click()
  const dialog = mgr.getByRole("dialog", { name: "Manifest for web" })
  await expect(dialog.getByRole("button", { name: "Download web.b64" })).toBeEnabled()
  await evidence(mgr, "28-manifest-again")
  const [download] = await Promise.all([mgr.waitForEvent("download"), dialog.getByRole("button", { name: "Download web.b64" }).click()])
  const manifest = readFileSync((await download.path())!, "utf8")
  await download.delete()
  await dialog.getByRole("button", { name: "Done" }).click()

  const old = new Machine("web")
  old.remove()
  const fresh = await new Machine("web").start()
  fresh.enrol(manifest, { up: ["--observe"] })
  const status = await fresh.up()
  expect(status.anchorId).toBe(node("web").anchorId)
  expect(status.ipv4).toBe(node("web").address)
  fresh.serve(node("web").address!, ["http"])
  await eventually("client reaches the rebuilt web", reachesWeb(node("web").address!), 120_000)
})

test("a revoked machine is refused its next renewal, and the record says why", async ({ as }) => {
  const mgr = await as("mgr")
  await mgr.goto("/protect/nodes")
  await mgr.getByRole("button", { name: "Open client" }).click()
  await sheet(mgr, "client").getByRole("button", { name: "Revoke" }).click()
  const dialog = mgr.getByRole("dialog", { name: "Revoke client?" })
  const stop = dialog.getByRole("button", { name: "Revoke node" })
  await expect(stop).toBeDisabled()
  await dialog.getByLabel("Type client to confirm").fill("client")
  await evidence(mgr, "29-revoke")
  await stop.click()
  await expect(dialog).toBeHidden()

  // The machine asks; guardian says no, the same no it says to anybody.
  expect(new Machine("client").run(["conflux", "renew"], { timeoutMs: 120_000 }).code).not.toBe(0)

  const client = node("client")
  const aud = await as("aud")
  await eventually("the refusal is recorded", async () => {
    const { body } = await call(aud, "GET", `/realms/${client.realmId}/renewals/history?node=${client.id}`)
    return (body.items as { outcome: string; reason: string | null }[]).some((r) => r.outcome === "refused" && /revoked/.test(r.reason ?? ""))
  }, 60_000)
  await mgr.goto("/protect/renewals")
  await mgr.getByRole("tab", { name: "Refused" }).click()
  await expect(mgr.locator("table tbody tr").filter({ hasText: "client" }).first()).toContainText("revoked")
  await evidence(mgr, "30-renewal-refused")

  // No longer asked in-band, and no longer listed as active.
  const nodes = (await call(aud, "GET", `/realms/${client.realmId}/nodes?status=active`)).body as { name: string }[]
  expect(nodes.map((n) => n.name)).not.toContain("client")
})

test("a sub-realm is archived only once nothing in it is active", async ({ as }) => {
  const admin = await as("sysadmin")
  const lab = load().realms.lab
  await admin.goto(`/protect/realms/${lab}`)
  // While nodes are active the page says so beside the button, which stays disabled: the API refuses it the same way.
  const archive = admin.getByRole("button", { name: "Archive realm" })
  await expect(archive).toBeDisabled()
  await expect(admin.getByText("Revoke its 2 active nodes first.")).toBeVisible()
  const refused = await call(admin, "DELETE", `/realms/${lab}`)
  expect(refused.status).toBe(409)
  expect(JSON.stringify(refused.body)).toMatch(/Realm has 2 active nodes\./)
  await evidence(admin, "31-archive-refused")

  for (const name of ["lab-1", "lab-2"]) {
    expect((await call(admin, "DELETE", `/realms/${lab}/nodes/${node(name).id}`)).status, `revoke ${name}`).toBe(200)
  }
  await admin.goto(`/protect/realms/${lab}`)
  await expect(archive).toBeEnabled()
  await archive.click()
  await admin.getByRole("dialog", { name: "Archive lab?" }).getByRole("button", { name: "Archive realm" }).click()
  await expect(admin).toHaveURL(/\/protect\/realms$/)
  await expect(admin.getByRole("main").getByRole("link", { name: /^lab/ })).toHaveCount(0)
  await evidence(admin, "32-realms-after-archive")
  const archived = (await call(admin, "GET", "/realms?status=archived")).body as { name: string }[]
  expect(archived.map((r) => r.name)).toContain("lab")
})
