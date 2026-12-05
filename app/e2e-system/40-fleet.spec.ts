import { readFileSync } from "node:fs"

import { call } from "./support/bff"
import { eventually } from "./support/docker"
import { HOST } from "./support/env"
import { evidence, expect, test } from "./support/fixtures"
import { Machine } from "./support/machine"
import { load, save } from "./support/state"

/**
 * The fleet, commissioned by a manager in the console and enrolled the way an
 * operator does it -- the manifest downloaded from the dialog, copied onto the
 * machine, `conflux enrol`, `conflux seed` (genesis) or `conflux up` (members):
 *
 *   guardian realm   genesis-1, genesis-2     public addresses on the `outside` network
 *   office           web (HTTP)  db (TCP echo; a router, for 55-control)  client (sends traffic)
 *                    finance (HTTP, compartment `finance`: same realm, never reachable)
 *   lab              lab-1 (DNS)  lab-2 (asks lab-1; exports no flow records)
 *
 * Traffic starts as soon as the machines are up, so by the time the telemetry
 * spec looks, flows and history are already there.
 */

// Each test builds on the one before: after a failure, the rest are skipped.
test.describe.configure({ mode: "serial" })
interface Planned {
  name: string
  realm: "root" | "office" | "lab"
  publicAddr?: string
  taints?: string
  flows?: false
  /** Started able to forward, so it can be told to serve a network. */
  router?: true
}

const FLEET: Planned[] = [
  { name: "genesis-1", realm: "root", publicAddr: "genesis-1:4700" },
  { name: "genesis-2", realm: "root", publicAddr: "genesis-2:4700" },
  { name: "web", realm: "office" },
  { name: "db", realm: "office", router: true },
  { name: "client", realm: "office" },
  { name: "finance", realm: "office", taints: "finance" },
  { name: "lab-1", realm: "lab" },
  { name: "lab-2", realm: "lab", flows: false },
]

/** What a manifest says in the clear: never its seed, chain or secrets. */
function publicFieldsOf(manifest: string) {
  const doc = JSON.parse(Buffer.from(manifest, "base64").toString("utf8")) as {
    kind: string
    renewalUrl: string
    bootstrap: string[]
    fallbackPeers?: string[]
    relay?: boolean
    fallbackListen?: string
    fallbackPath?: string
    taints?: string[]
    export?: { endpoint: string; flows: boolean; metricIntervalNanos?: number }
  }
  return {
    kind: doc.kind,
    renewalUrl: doc.renewalUrl,
    bootstrap: doc.bootstrap,
    fallbackPeers: doc.fallbackPeers ?? [],
    relay: doc.relay,
    fallbackListen: doc.fallbackListen,
    fallbackPath: doc.fallbackPath,
    endpoint: doc.export?.endpoint,
    flows: doc.export?.flows,
    interval: doc.export?.metricIntervalNanos,
  }
}

test("a manager commissions every machine in the console, and each one comes up", async ({ as }) => {
  test.setTimeout(15 * 60_000)
  const mgr = await as("mgr")
  await mgr.goto("/protect/nodes")
  const realms = load().realms

  for (const m of FLEET) {
    await mgr.getByRole("button", { name: "Commission node" }).click()
    const form = mgr.getByRole("dialog", { name: "Commission node" })
    const next = form.getByRole("button", { name: "Next" })
    // Realm, identity, (stream fallback for genesis), options, then the review that signs it.
    await form.getByRole("radio", { name: new RegExp(`^${m.realm === "root" ? "guardian realm" : m.realm}`) }).check()
    await next.click()
    await form.getByLabel("Name", { exact: true }).fill(m.name)
    if (m.publicAddr) await form.getByLabel("Public address", { exact: true }).fill(m.publicAddr)
    if (m.taints) await form.getByLabel("Compartments", { exact: true }).fill(m.taints)
    await next.click()
    if (m.realm === "root") {
      await expect(form.getByLabel("Stream-fallback carriers")).toBeVisible()
      await next.click()
    }
    // Observe traffic: still the API's `flows`, which feeds flows and the PQC inventory.
    const flows = form.getByRole("checkbox", { name: "Observe traffic" })
    await expect(flows).toBeChecked()
    if (m.flows === false) await flows.uncheck()
    await next.click()
    const sign = form.getByRole("button", { name: "Commission and sign" })
    await expect(sign).toBeVisible()
    if (m.name === "genesis-1") await evidence(mgr, "13-commission-genesis")
    if (m.name === "lab-2") await evidence(mgr, "14-commission-without-flows")
    await sign.click()

    const shown = mgr.getByRole("dialog", { name: `${m.name} commissioned` })
    if (m.name === "web") {
      await expect(shown.getByRole("button", { name: "Download web.b64" })).toBeEnabled()
      await evidence(mgr, "15-manifest")
    }
    const [download] = await Promise.all([
      mgr.waitForEvent("download"),
      shown.getByRole("button", { name: `Download ${m.name}.b64` }).click(),
    ])
    const manifest = readFileSync((await download.path())!, "utf8")
    await download.delete()

    const seen = publicFieldsOf(manifest)
    expect(seen.kind).toBe("anchor")
    expect(seen.renewalUrl).toMatch(new RegExp(`^https://${HOST.replace(".", "\\.")}/nodes/[0-9a-f-]{36}/credential$`))
    expect(seen.bootstrap).toContain("genesis-1:4700")
    expect(seen.fallbackPeers.some((p) => p.endsWith("@tls://genesis-1:443"))).toBe(true)
    if (m.realm === "root") {
      expect(seen.relay).toBe(true)
      expect(seen.fallbackListen).toBe(":443")
      expect(seen.fallbackPath).toBe("/anchor")
    }
    expect(seen.endpoint).toBe(`${HOST}:443`)
    expect(seen.interval, "the suite's 5 s export interval").toBe(5_000_000_000)
    expect(seen.flows).toBe(m.flows !== false)

    // `seed` for genesis nodes, `up` for members: with the observer where the node
    // exports flows, since anchor records a flow only through it.
    const verb = m.realm === "root" ? "seed" : "up"
    if (m.flows === false) await expect(shown).not.toContainText("--observe")
    else await expect(shown).toContainText(`sudo conflux ${verb} --observe`)
    const machine = await new Machine(m.name).start({ forwarding: m.router })
    machine.enrol(manifest, { verb, up: m.flows === false ? [] : ["--observe"] })
    await shown.getByRole("button", { name: "Done" }).click()
    await expect(shown).toBeHidden()
  }

  // What the API says about each, kept for the specs after this one.
  for (const realm of ["root", "office", "lab"] as const) {
    const { body } = await call(mgr, "GET", `/realms/${realms[realm]}/nodes?status=active`)
    save((s) => {
      for (const n of body as { id: string; name: string; address: string | null; anchorId: string; publicAddr: string | null }[]) {
        s.nodes[n.name] = { id: n.id, realmId: realms[realm], realm, address: n.address, anchorId: n.anchorId, publicAddr: n.publicAddr }
      }
    })
  }
  const nodes = load().nodes
  expect(Object.keys(nodes).sort()).toEqual(FLEET.map((m) => m.name).sort())

  // Every anchor is up, and is the anchor guardian says it commissioned.
  for (const m of FLEET) {
    const status = await new Machine(m.name).up()
    expect(status.anchorId, m.name).toBe(nodes[m.name].anchorId)
    if (m.realm !== "root") expect(status.ipv4, m.name).toBe(nodes[m.name].address)
  }

  await mgr.goto("/protect/nodes")
  for (const m of FLEET) await expect(mgr.getByRole("button", { name: `Open ${m.name}` })).toBeVisible()
  await evidence(mgr, "16-fleet")
})

test("the machines serve, and the clients start talking", async () => {
  const n = load().nodes
  const address = (name: string) => n[name].address!

  new Machine("web").serve(address("web"), ["http"])
  new Machine("db").serve(address("db"), ["echo"])
  new Machine("finance").serve(address("finance"), ["http"])
  new Machine("lab-1").serve(address("lab-1"), ["dns"])
  new Machine("client").serve(address("client"), ["traffic"], [`http:${address("web")}`, `tcp:${address("db")}`, `ping:${address("web")}`])
  new Machine("lab-2").serve(address("lab-2"), ["traffic"], [`dns:${address("lab-1")}`])

  for (const [name, unit] of [["web", "http"], ["db", "echo"], ["lab-1", "dns"]] as const) {
    await eventually(`${name}'s ${unit} service`, () => new Machine(name).run(["systemctl", "is-active", `guardian-${unit}.service`]).out.trim() === "active", 60_000)
  }
})
