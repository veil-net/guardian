import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { call } from "./support/bff"
import { eventually, must } from "./support/docker"
import { TREE } from "./support/env"
import { evidence, expect, test } from "./support/fixtures"
import { Machine } from "./support/machine"
import { load, node } from "./support/state"

/**
 * Realm control with GUARDIAN_CONSOLE_CONTROL=off, end to end: the console
 * acts on no machine, an admin issues a control credential for an operator's
 * own anchor, and the operator blocks db from anchorctl on a workstation of
 * their own -- the key never leaving it.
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
/** anchord's control socket on the workstation, and the token it takes. */
const DIAL = ["-socket", "/run/anchor/control.sock", "-token-file", "/root/op/token"]
const anchorctl = (args: string[], timeoutMs = 60_000) => operator.must(["anchorctl", ...args, ...DIAL], { timeoutMs })

const echoes = () =>
  web.run(["sh", "-c", `printf 'hello\\n' | socat -T 3 - TCP:${node("db").address!}:5432,connect-timeout=5`]).out.trim() ===
  "hello"

test("with console control on, guardian issues no control credential", async ({ as }) => {
  const { realms } = load()
  const admin = await as("sysadmin")
  const refused = await call(admin, "POST", `/realms/${realms.office}/control-credentials`, {
    anchorId: node("db").anchorId,
    powers: ["block"],
  })
  expect(refused.status).toBe(409)
  expect(refused.body.message).toMatch(/Console control is on/)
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
  await admin.goto("/nodes")
  await admin.getByRole("button", { name: "Open db" }).click()
  const db = admin.locator("[data-slot=sheet-content]").filter({ has: admin.getByRole("heading", { name: "db", exact: true }) })
  await expect(db).toContainText("Console control is off on this guardian")
  await expect(db.getByRole("button", { name: "Block", exact: true })).toHaveCount(0)
  await evidence(admin, "97-console-control-off")
})

test("an admin issues a control credential for the operator's own anchor, and the operator blocks db with it", async ({
  as,
}) => {
  test.setTimeout(8 * 60_000)
  const { realms } = load()

  // A workstation: anchord with a token of its own, and a key made there.
  await operator.start()
  operator.must(["sh", "-c", "umask 077 && mkdir -p /run/anchor /root/op/state && head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \\n' > /root/op/token"])
  operator.must(["systemd-run", "--unit", "operator-anchord", "/usr/local/bin/anchord", ...DIAL])
  await eventually("anchord listens on the workstation", () => operator.run(["test", "-S", "/run/anchor/control.sock"]).code === 0, 30_000, 1_000)
  const anchorId = (
    await eventually("a key made on the workstation", () => {
      const r = operator.run(["anchorctl", "keygen", "-out", "/root/op/op.key", ...DIAL])
      return r.code === 0 ? r.out.trim() : null
    }, 30_000)
  ).match(/anchor[a-z0-9]+/)![0]

  // The admin issues it in the console, for that AnchorID and block alone.
  const admin = await as("sysadmin")
  await admin.goto(`/realms/${realms.office}`)
  await admin.getByRole("button", { name: "Issue a control credential" }).click()
  const form = admin.getByRole("dialog", { name: "Control credential for office" })
  await form.getByLabel("Your anchor’s AnchorID").fill(anchorId)
  await form.getByRole("checkbox", { name: "Block" }).check()
  const [answered] = await Promise.all([
    admin.waitForResponse((r) => r.url().endsWith("/control-credentials") && r.request().method() === "POST"),
    form.getByRole("button", { name: "Issue credential" }).click(),
  ])
  expect(answered.status(), "issued: 201 Created").toBe(201)
  const issued = (await answered.json()) as { taint: string; genesis: string; bootstrap: string[]; powers: string[] }
  expect(issued.powers).toEqual(["block"])
  const shown = admin.getByRole("dialog", { name: "Your credential for office" })
  await expect(shown).toContainText(issued.taint)
  await evidence(admin, "97-control-credential")

  // op.cred as the console hands it over, onto the workstation.
  const [download] = await Promise.all([admin.waitForEvent("download"), shown.getByRole("button", { name: "Download op.cred" }).click()])
  const dir = mkdtempSync(join(tmpdir(), "op-"))
  try {
    const file = join(dir, "op.cred")
    await download.saveAs(file)
    expect(readFileSync(file).length).toBeGreaterThan(0)
    must(["cp", file, `${operator.container}:/root/op/op.cred`])
  } finally {
    rmSync(dir, { recursive: true, force: true })
    await download.delete()
  }
  await shown.getByRole("button", { name: "Done" }).click()

  // The operator's anchor, in office, in a compartment of its own.
  operator.must(["sh", "-c", `printf '%s' ${issued.genesis} > /root/op/genesis.pub`])
  anchorctl([
    "start", "-identity", "/root/op/op.key", "-root", "/root/op/genesis.pub", "-cred", "/root/op/op.cred",
    "-taints", issued.taint, "-peers", issued.bootstrap.join(","), "-dir", "/root/op/state", "-relay", "no",
  ], 120_000)
  // A block needs the realm to have seen db: a connection proves it.
  const db = node("db").anchorId
  await eventually("the operator's anchor connects to db", () => operator.run(["anchorctl", "connect", "-to", db, ...DIAL], { timeoutMs: 30_000 }).code === 0, 120_000, 3_000)

  expect(echoes(), "web reaches db before the block").toBe(true)
  anchorctl(["block", "-target", db, "-reason", "system suite: from the CLI"])
  await eventually("web can no longer reach db", () => !echoes(), 120_000, 3_000)

  // The realm holds it, signed by the operator's anchor, not an admin node: the
  // office admin node, restarted with the api, hears of it as every member does.
  await eventually(
    "office's admin node holds the operator's block",
    async () => {
      const { body } = await call(admin, "GET", `/realms/${realms.office}/blocks`)
      return Array.isArray(body) && body.some((b: { anchorId: string; issuer: string }) => b.anchorId === db && b.issuer === anchorId)
    },
    120_000,
    3_000
  )

  anchorctl(["unblock", "-target", db])
  await eventually("web reaches db again", echoes, 180_000, 3_000)
})

test("the issue is on record, and a manager is held to the networks", async ({ as }) => {
  const { realms } = load()
  const aud = await as("aud")
  const events = (await call(aud, "GET", `/realms/${realms.office}/control-events`)).body as {
    actor: string
    action: string
    outcome: string
    nodeId: string | null
    details: { powers?: string[] }
  }[]
  expect(events[0]).toEqual(
    expect.objectContaining({ actor: "sysadmin", action: "credential-issued", outcome: "done", nodeId: null })
  )
  expect(events[0].details.powers).toEqual(["block"])

  const mgr = await as("mgr")
  const ask = (powers: string[]) =>
    call(mgr, "POST", `/realms/${realms.office}/control-credentials`, { anchorId: node("db").anchorId, powers })
  expect((await ask(["block"])).status, "block is an admin's").toBe(403)
  expect((await ask(["subnets"])).status, "networks are a manager's").toBe(201)

  operator.remove()
})
