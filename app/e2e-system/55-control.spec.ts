import type { Page } from "@playwright/test"

import { call } from "./support/bff"
import { eventually } from "./support/docker"
import { evidence, expect, test } from "./support/fixtures"
import { Machine } from "./support/machine"
import { load, node } from "./support/state"

/**
 * Realm control, end to end: an operator acts on a running machine from the
 * console, the realm's admin node carries it out with a power it holds for
 * that one action, and the overlay changes under real traffic.
 *
 * Done to `db`, which no later spec touches, and undone before the next spec:
 * telemetry, renewals and lifecycle all expect every machine as it was.
 */

// Each test builds on the one before: after a failure, the rest are skipped.
test.describe.configure({ mode: "serial" })
const client = new Machine("client")

const sheet = (page: Page, name: string) =>
  page.locator("[data-slot=sheet-content]").filter({ has: page.getByRole("heading", { name, exact: true }) })

/** client's TCP echo to db's overlay address, as 50-dataplane proves it first. */
const echoes = () => {
  const db = node("db").address!
  return client.run(["sh", "-c", `printf 'hello\\n' | socat -T 3 - TCP:${db}:5432,connect-timeout=5`]).out.trim() === "hello"
}

const openNode = async (page: Page, name: string) => {
  await page.goto("/nodes")
  await page.getByRole("button", { name: `Open ${name}` }).click()
  return sheet(page, name)
}

test("an admin blocks a running machine from the console, and the realm shuts it out", async ({ as }) => {
  const { realms } = load()
  expect(echoes(), "client reaches db before the block").toBe(true)

  const admin = await as("sysadmin")
  const db = await openNode(admin, "db")
  await db.getByRole("button", { name: "Block", exact: true }).click()
  const dialog = admin.getByRole("dialog", { name: "Block db?" })
  await dialog.getByLabel("Reason").fill("system suite: shut out while it runs")
  await evidence(admin, "55-block-dialog")
  await dialog.getByRole("button", { name: "Block db" }).click()
  await expect(dialog).toHaveCount(0)
  await expect(db.getByText("blocked", { exact: true }).first()).toBeVisible()

  // Every member treats db as an outsider now: client's echo stops, with db
  // still running and told nothing.
  await eventually("client can no longer reach db", () => !echoes(), 120_000, 3_000)
  expect(new Machine("db").status()?.anchorId, "db is still up").toBe(node("db").anchorId)

  // The realm holds it, and the console says so.
  const blocks = await call(admin, "GET", `/realms/${realms.office}/blocks`)
  expect(blocks.status).toBe(200)
  expect(blocks.body).toEqual([
    expect.objectContaining({ anchorId: node("db").anchorId, nodeId: node("db").id, reason: "system suite: shut out while it runs", until: null }),
  ])
  await evidence(admin, "55-blocked")
})

test("the action is on record, by whom, for an auditor", async ({ as }) => {
  const { realms } = load()
  const aud = await as("aud")

  const events = await call(aud, "GET", `/realms/${realms.office}/control-events`)
  expect(events.status).toBe(200)
  expect(events.body[0]).toEqual(
    expect.objectContaining({ actor: "sysadmin", nodeId: node("db").id, action: "blocked", outcome: "done" })
  )
  // A manager may not block: realm control's tiers hold at the API.
  const mgr = await as("mgr")
  const refused = await call(mgr, "POST", `/realms/${realms.office}/nodes/${node("db").id}/block`, { reason: "no" })
  expect(refused.status).toBe(403)
})

test("unblocking lets it back in, and traffic resumes", async ({ as }) => {
  const { realms } = load()
  const admin = await as("sysadmin")
  const db = await openNode(admin, "db")
  await db.getByRole("button", { name: "Unblock", exact: true }).click()
  const dialog = admin.getByRole("dialog", { name: "Unblock db?" })
  await dialog.getByRole("button", { name: "Unblock db" }).click()
  await expect(dialog).toHaveCount(0)

  await eventually("client reaches db again", echoes, 180_000, 3_000)
  expect((await call(admin, "GET", `/realms/${realms.office}/blocks`)).body).toEqual([])
})
