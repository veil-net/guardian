import { readFile } from "node:fs/promises"

import { call } from "./support/bff"
import { eventually, must } from "./support/docker"
import { TREE } from "./support/env"
import { evidence, expect, test } from "./support/fixtures"
import { Machine } from "./support/machine"
import { load, node } from "./support/state"

/**
 * Realm control with GUARDIAN_CONSOLE_CONTROL=off, end to end: the console
 * acts on no machine, an admin issues a control credential -- a fixed-term
 * conflux manifest for an anchor guardian mints -- and the operator blocks db
 * from conflux on a machine of their own, as the dialog tells them to.
 *
 * After lifecycle, because it restarts the api with console control off and
 * nothing after it expects the console to act: account-changes, next, changes
 * people. Traffic is web's -- lifecycle rebuilt it and left it active -- since
 * client is revoked by then.
 */

// Each test builds on the one before: after a failure, the rest are skipped.
test.describe.configure({ mode: "serial" })

const web = new Machine("web")
const operator = new Machine("operator")
/** An order, as the operator types it: conflux passes it to its anchorctl. */
const conflux = (args: string[], timeoutMs = 60_000) => operator.must(["conflux", ...args], { timeoutMs })

const echoes = () =>
  web.run(["sh", "-c", `printf 'hello\\n' | socat -T 3 - TCP:${node("db").address!}:5432,connect-timeout=5`]).out.trim() ===
  "hello"

test("with console control on, guardian issues no control credential", async ({ as }) => {
  const { realms } = load()
  const admin = await as("sysadmin")
  const refused = await call(admin, "POST", `/realms/${realms.office}/control-credentials`, { powers: ["block"] })
  expect(refused.status).toBe(409)
  expect(refused.body.message).toMatch(/Console control is enabled/)
})

test("turned off, the console acts on no machine and says where to act from", async ({ as }) => {
  test.setTimeout(5 * 60_000)
  // What an operator does: the setting, and the api recreated with it.
  // In the run's tree, where .env names the project and its compose files; the
  // setting in the environment wins over .env's, as it would for an operator.
  must(["compose", "up", "-d", "--no-deps", "--no-build", "--pull", "never", "--wait", "--wait-timeout", "300", "api"], {
    cwd: TREE,
    env: { GUARDIAN_CONSOLE_CONTROL: "off" },
    timeoutMs: 330_000,
  })

  const admin = await as("sysadmin")
  await eventually(
    "the api says console control is off",
    async () => (await call(admin, "GET", "/guardian")).body.control === "cli",
    120_000
  )
  await admin.goto("/protect/nodes")
  await admin.getByRole("button", { name: "Open db" }).click()
  const db = admin.locator("[data-slot=sheet-content]").filter({ has: admin.getByRole("heading", { name: "db", exact: true }) })
  await expect(db).toContainText("Console control is off on this guardian")
  await expect(db).toContainText("from the conflux CLI")
  await expect(db.getByRole("button", { name: "Edit compartments", exact: true })).toHaveCount(0)
  // Whether the realm lets it in is on its Access tab, and lifting or laying a block is the CLI's.
  await db.getByRole("tab", { name: "Access" }).click()
  await expect(db.getByRole("definition").filter({ hasText: /blocked/i })).toBeVisible()
  await expect(db.getByRole("button", { name: "Block node", exact: true })).toHaveCount(0)
  await evidence(admin, "97-console-control-off")
})

test("an admin issues a control credential, and the operator blocks db from conflux with it", async ({ as }) => {
  test.setTimeout(8 * 60_000)
  const { realms } = load()

  // The admin issues it in the console, for block alone.
  const admin = await as("sysadmin")
  await admin.goto(`/protect/realms/${realms.office}`)
  await admin.getByRole("button", { name: "Issue control credential" }).click()
  const form = admin.getByRole("dialog", { name: "Control credential for office" })
  // Powers, then lifetime as offered, then the review that issues it.
  await form.getByRole("checkbox", { name: "Block" }).check()
  await form.getByRole("button", { name: "Next" }).click()
  await form.getByRole("button", { name: "Next" }).click()
  const [answered] = await Promise.all([
    admin.waitForResponse((r) => r.url().endsWith("/control-credentials") && r.request().method() === "POST"),
    form.getByRole("button", { name: "Issue credential" }).click(),
  ])
  expect(answered.status(), "issued: 201 Created").toBe(201)
  const issued = (await answered.json()) as { anchorId: string; taint: string; powers: string[] }
  expect(issued.powers).toEqual(["block"])
  const shown = admin.getByRole("dialog", { name: "Control credential issued for office" })
  await expect(shown).toContainText(issued.anchorId)
  await expect(shown).toContainText("sudo conflux enrol --manifest office-control.b64")
  await evidence(admin, "97-control-credential")

  // The manifest as the console hands it over, onto a machine of the operator's
  // own, enrolled and brought up with the dialog's commands.
  const [download] = await Promise.all([
    admin.waitForEvent("download"),
    shown.getByRole("button", { name: "Download office-control.b64" }).click(),
  ])
  const manifest = await readFile((await download.path())!, "utf8")
  await download.delete()
  await shown.getByRole("button", { name: "Done" }).click()

  await operator.start()
  operator.enrol(manifest, { api: null, up: ["--no-ipv4"] })
  const up = await operator.up()
  expect(up.anchorId, "conflux runs the anchor guardian minted").toBe(issued.anchorId)
  expect(operator.must(["conflux", "status"])).toContain(issued.taint)

  // A block needs the realm to have seen db: a connection proves it.
  const db = node("db").anchorId
  await eventually(
    "the operator's anchor connects to db",
    () => operator.run(["conflux", "connect", "-to", db], { timeoutMs: 30_000 }).code === 0,
    120_000,
    3_000
  )

  expect(echoes(), "web reaches db before the block").toBe(true)
  conflux(["block", "-target", db, "-reason", "system suite: from conflux"])
  await eventually("web can no longer reach db", () => !echoes(), 120_000, 3_000)

  // The realm holds it, signed by the operator's anchor, not an admin node: the
  // office admin node, restarted with the api, hears of it as every member does.
  await eventually(
    "office's admin node holds the operator's block",
    async () => {
      const { body } = await call(admin, "GET", `/realms/${realms.office}/blocks`)
      return (
        Array.isArray(body) &&
        body.some((b: { anchorId: string; issuer: string }) => b.anchorId === db && b.issuer === issued.anchorId)
      )
    },
    120_000,
    3_000
  )

  conflux(["unblock", "-target", db])
  await eventually("web reaches db again", echoes, 180_000, 3_000)

  // Done: the operator removes the anchor, as the dialog says.
  conflux(["uninstall", "--yes"], 120_000)
  expect(operator.run(["test", "-e", "/var/lib/conflux/manifest.b64"]).code, "nothing of it is left").not.toBe(0)
})

test("the issue is on record, and a manager is held to the networks", async ({ as }) => {
  const { realms } = load()
  const aud = await as("aud")
  const events = (await call(aud, "GET", `/realms/${realms.office}/control-events`)).body.items as {
    actor: string
    action: string
    outcome: string
    nodeId: string | null
    details: { powers?: string[]; anchorId?: string }
  }[]
  expect(events[0]).toEqual(
    expect.objectContaining({ actor: "sysadmin", action: "credential-issued", outcome: "done", nodeId: null })
  )
  expect(events[0].details.powers).toEqual(["block"])
  expect(events[0].details.anchorId).toMatch(/^anchor[a-z0-9]+$/)

  const mgr = await as("mgr")
  const ask = (powers: string[]) => call(mgr, "POST", `/realms/${realms.office}/control-credentials`, { powers })
  expect((await ask(["block"])).status, "block is an admin's").toBe(403)
  expect((await ask(["subnets"])).status, "networks are a manager's").toBe(201)

  operator.remove()
})
