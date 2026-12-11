import type { Page } from "@playwright/test"

import { call } from "./support/bff"
import { docker, eventually, must } from "./support/docker"
import { MACHINE_IMAGE, NETWORK, RUN } from "./support/env"
import { evidence, expect, test } from "./support/fixtures"
import { INTO_TUN, Machine } from "./support/machine"
import { load, node } from "./support/state"

/**
 * Realm control, end to end: an operator acts on a running machine from the
 * console, the realm's admin node carries it out with a power it holds for
 * that one action, and the overlay changes under real traffic -- a block shuts
 * db out, a move puts it in finance's compartment and back, and an order has it
 * serve a LAN that client then reaches through it.
 *
 * Done to `db`, which no later spec touches, and undone before the next spec:
 * telemetry, renewals and lifecycle all expect every machine as it was.
 */

// Each test builds on the one before: after a failure, the rest are skipped.
test.describe.configure({ mode: "serial" })
const client = new Machine("client")

const sheet = (page: Page, name: string) =>
  page.locator("[data-slot=sheet-content]").filter({ has: page.getByRole("heading", { name, exact: true }) })

/** A TCP echo from a machine to an address, answered or not. */
const echoesFrom = (from: Machine, to: string) =>
  from.run(["sh", "-c", `printf 'hello\\n' | socat -T 3 - TCP:${to},connect-timeout=5`]).out.trim() === "hello"

/** client's TCP echo to db's overlay address, as 50-dataplane proves it first. */
const echoes = () => echoesFrom(client, `${node("db").address!}:5432`)

/** A set of compartments as the console says it. */
const described = (taints: string[]) => (taints.length ? taints.join(", ") : "Default compartment")

/** A machine's sheet, on its Overview, or on the tab named: Access holds the block. */
const openNode = async (page: Page, name: string, tab?: "Access") => {
  await page.goto("/protect/nodes")
  await page.getByRole("button", { name: `Open ${name}` }).click()
  const opened = sheet(page, name)
  if (tab) await opened.getByRole("tab", { name: tab }).click()
  return opened
}

test("an admin blocks a running machine from the console, and the realm shuts it out", async ({ as }) => {
  const { realms } = load()
  expect(echoes(), "client reaches db before the block").toBe(true)

  const admin = await as("sysadmin")
  const db = await openNode(admin, "db", "Access")
  await db.getByRole("button", { name: "Block node", exact: true }).click()
  const dialog = admin.getByRole("dialog", { name: "Block db?" })
  await dialog.getByLabel("Reason").fill("system suite: shut out while it runs")
  await evidence(admin, "55-block-dialog")
  await dialog.getByRole("button", { name: "Block db" }).click()
  await expect(dialog).toHaveCount(0, { timeout: 65_000 })
  await expect(db.getByText("Blocked", { exact: true }).first()).toBeVisible()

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
  expect(events.body.items[0]).toEqual(
    expect.objectContaining({ actor: "sysadmin", nodeId: node("db").id, action: "blocked", outcome: "done" })
  )
  // And in every realm's record, naming the realm, with its name in the file.
  const all = (await call(aud, "GET", "/control-events")).body.items as { id: string }[]
  expect(all.find((e) => e.id === events.body.items[0].id)).toEqual({ ...events.body.items[0], realmId: realms.office })
  const file = await call(aud, "GET", "/control-events.csv")
  expect(file.status).toBe(200)
  expect(String(file.body).split("\r\n")[0]).toBe("at,realm,actor,node_id,action,outcome,details,message,source_addr")
  expect(String(file.body)).toContain(`,office,sysadmin,${node("db").id},blocked,done,`)
  // A manager may not block: realm control's tiers hold at the API.
  const mgr = await as("mgr")
  const refused = await call(mgr, "POST", `/realms/${realms.office}/nodes/${node("db").id}/block`, { reason: "no" })
  expect(refused.status).toBe(403)
})

test("unblocking lets it back in, and traffic resumes", async ({ as }) => {
  const { realms } = load()
  const admin = await as("sysadmin")
  const db = await openNode(admin, "db", "Access")
  await db.getByRole("button", { name: "Unblock", exact: true }).click()
  const dialog = admin.getByRole("dialog", { name: "Unblock db?" })
  await dialog.getByRole("button", { name: "Unblock db" }).click()
  await expect(dialog).toHaveCount(0, { timeout: 65_000 })

  await eventually("client reaches db again", echoes, 180_000, 3_000)
  expect((await call(admin, "GET", `/realms/${realms.office}/blocks`)).body).toEqual([])
})

test("an admin moves db into another compartment, and the overlay follows it through a renewal", async ({ as }) => {
  const { realms } = load()
  const finance = new Machine("finance")
  const financeEchoes = () => echoesFrom(finance, `${node("db").address!}:5432`)
  expect(financeEchoes(), "finance, in its own compartment, cannot reach db before the move").toBe(false)

  const admin = await as("sysadmin")
  const taints = `/realms/${realms.office}/nodes/${node("db").id}/taints`
  // Wherever the manager put it at commissioning: the console offers the realm's name.
  const { commissioned } = (await call(admin, "GET", taints)).body as { commissioned: string[] }
  const db = await openNode(admin, "db")
  await expect(db).toContainText(`${described(commissioned)} · as commissioned`)
  // Moved where the compartments show, in the sheet.
  await db.getByRole("button", { name: "Edit compartments" }).click()
  const form = db.getByRole("form", { name: "Edit compartments" })
  await form.getByLabel("Compartments", { exact: true }).fill("finance")
  await evidence(admin, "55-compartments-edit")
  await form.getByRole("button", { name: "Move" }).click()
  await expect(form).toHaveCount(0, { timeout: 35_000 })
  await expect(db).toContainText(/finance · moved/)

  // db is in finance now, on every member: client is cut off and finance let in.
  await eventually("client can no longer reach db", () => !echoes(), 60_000, 2_000)
  await eventually("finance reaches db", financeEchoes, 60_000, 2_000)
  await evidence(admin, "55-moved")

  // A renewal restates the set db was commissioned with -- the only one anchor
  // renews it with -- and the move stands across it.
  new Machine("db").must(["conflux", "renew"], { timeoutMs: 120_000 })
  expect(echoes(), "client is still cut off after db renews").toBe(false)
  expect(financeEchoes(), "finance still reaches db after it renews").toBe(true)

  expect((await call(admin, "GET", taints)).body).toEqual(
    expect.objectContaining({ commissioned, moved: expect.objectContaining({ taints: ["finance"] }) })
  )
  // On record by how many, never which; and a manager neither reads nor moves compartments.
  const aud = await as("aud")
  const events = (await call(aud, "GET", `/realms/${realms.office}/control-events`)).body.items as { action: string; details: object }[]
  expect(events[0]).toEqual(expect.objectContaining({ action: "taints-moved", outcome: "done", details: { count: 1, gen: expect.any(String) } }))
  const mgr = await as("mgr")
  expect((await call(mgr, "GET", taints)).status).toBe(403)
  expect((await call(mgr, "PUT", taints, { taints: [] })).status).toBe(403)
})

test("moving db back puts it where it was commissioned, and client reaches it again", async ({ as }) => {
  const { realms } = load()
  const admin = await as("sysadmin")
  const { commissioned } = (await call(admin, "GET", `/realms/${realms.office}/nodes/${node("db").id}/taints`)).body as {
    commissioned: string[]
  }
  const db = await openNode(admin, "db")
  await db.getByRole("button", { name: "Edit compartments" }).click()
  const form = db.getByRole("form", { name: "Edit compartments" })
  await form.getByRole("button", { name: "Use commissioned set" }).click()
  await expect(form.getByLabel("Compartments", { exact: true })).toHaveValue(commissioned.join(", "))
  await form.getByRole("button", { name: "Move" }).click()
  await expect(form).toHaveCount(0, { timeout: 35_000 })
  await expect(db).toContainText(`${described(commissioned)} · moved`)

  await eventually("client reaches db again", echoes, 60_000, 2_000)
  expect(echoesFrom(new Machine("finance"), `${node("db").address!}:5432`), "finance is shut out again").toBe(false)
})

test("a manager has db serve a LAN, and client reaches a host on it through db", async ({ as }) => {
  const { realms } = load()
  // A LAN behind db, with a host on it that runs no anchor: what a site
  // network behind a router is. Internal, as every network in the run is.
  const lan = `${RUN}-lan`
  const lanhost = `${RUN}-lanhost`
  const dbMachine = new Machine("db")
  must(["network", "create", "--internal", "--subnet", "192.168.77.0/24", "--label", `guardian-system.run=${RUN}`, lan])
  must(["network", "connect", "--ip", "192.168.77.2", lan, dbMachine.container])
  must([
    "run", "-d", "--name", lanhost, "--label", `guardian-system.run=${RUN}`,
    "--network", lan, "--ip", "192.168.77.10", "--entrypoint", "socat",
    MACHINE_IMAGE, "TCP-LISTEN:7000,reuseaddr,fork", "EXEC:/bin/cat",
  ])
  // client's default route. A real host has one, and anchor pins db's own
  // address on the LAN to it rather than carry it over the overlay -- with no
  // next hop it would refuse the whole network. The run's networks are
  // internal, so it leads nowhere.
  const subnet = must(["network", "inspect", "-f", "{{range .IPAM.Config}}{{.Subnet}}{{end}}", NETWORK]).trim()
  const nextHop = subnet.replace(/\.0\/\d+$/, ".1")
  client.must(["ip", "route", "replace", "default", "via", nextHop])
  const lanEchoes = () => echoesFrom(client, "192.168.77.10:7000")

  try {
    expect(lanEchoes(), "client cannot reach the LAN before db serves it").toBe(false)

    const mgr = await as("mgr")
    const db = await openNode(mgr, "db")
    await expect(db.getByRole("button", { name: "Edit compartments" }), "a manager does not move compartments").toHaveCount(0)
    // Asking db what it serves is an order to it, made only when the networks are edited.
    await db.getByRole("button", { name: "Edit networks" }).click()
    const form = db.getByRole("form", { name: "Edit networks" })
    await expect(form).toContainText("Node configuration")

    // A network db is not on: anchor refuses the list, and says why.
    await form.getByLabel("Serve").fill("10.99.0.0/24")
    await form.getByRole("button", { name: "Serve these" }).click()
    await expect(form.getByRole("alert")).toContainText("10.99.0.0/24")

    await form.getByLabel("Serve").fill("192.168.77.0/24")
    await evidence(mgr, "55-networks-edit")
    await form.getByRole("button", { name: "Serve these" }).click()
    await expect(form).toHaveCount(0, { timeout: 35_000 })

    // Every member routes the LAN into its overlay device, and client's
    // connection to a host on it goes through db.
    await eventually(
      "client routes the LAN over the overlay",
      () => INTO_TUN.test(client.run(["ip", "route", "get", "192.168.77.10"]).out),
      60_000,
      2_000
    )
    await eventually("client reaches the LAN host through db", lanEchoes, 60_000, 2_000)

    const subnets = `/realms/${realms.office}/nodes/${node("db").id}/subnets`
    expect((await call(mgr, "GET", subnets)).body).toEqual(
      expect.objectContaining({ entries: ["192.168.77.0/24"], source: "console", offered: ["192.168.77.0/24"] })
    )
    const aud = await as("aud")
    expect((await call(aud, "GET", subnets)).status, "an auditor does not ask a machine what it serves").toBe(403)
    const events = (await call(aud, "GET", `/realms/${realms.office}/control-events`)).body.items as object[]
    expect(events[0]).toEqual(expect.objectContaining({ actor: "mgr", action: "subnets-set", outcome: "done" }))

    // Serving nothing takes the LAN away again.
    await db.getByRole("button", { name: "Edit networks" }).click()
    await expect(form).toContainText("This console")
    await form.getByLabel("Serve").fill("")
    await form.getByRole("button", { name: "Serve nothing" }).click()
    await expect(form).toHaveCount(0, { timeout: 35_000 })
    await eventually("client no longer reaches the LAN", () => !lanEchoes(), 60_000, 2_000)
  } finally {
    client.run(["ip", "route", "del", "default", "via", nextHop])
    docker(["rm", "-f", lanhost])
    docker(["network", "disconnect", "-f", lan, dbMachine.container])
    docker(["network", "rm", lan])
  }
})
