import type { Page } from "@playwright/test"

import { call } from "./support/bff"
import { eventually } from "./support/docker"
import { evidence, expect, test } from "./support/fixtures"
import { load, node } from "./support/state"

/**
 * The fleet as the console reads it, from the real machines: every node's
 * own account of itself in-band through the realm's admin node, its OTLP export
 * kept in Prometheus as history, and its flows -- client's to web and db,
 * lab-2's DNS questions as lab-1 sees them. The suite's stack asks every 5 s
 * and scrapes every 5 s, so none of this waits on production intervals.
 */

// Each test builds on the one before: after a failure, the rest are skipped.
test.describe.configure({ mode: "serial" })
const sheet = (page: Page, name: string) =>
  page.locator("[data-slot=sheet-content]").filter({ has: page.getByRole("heading", { name, exact: true }) })

/** A machine's sheet from the Telemetry page, open on its Telemetry tab. */
async function openNode(page: Page, realm: "root" | "office" | "lab", name: string) {
  await page.goto(`/protect/telemetry?realm=${load().realms[realm]}`)
  await page.getByRole("button", { name: `Open ${name}` }).click()
  const panel = sheet(page, name)
  await expect(panel).toBeVisible()
  await panel.getByRole("tab", { name: "Telemetry" }).click()
  return panel
}

test("every node answers in-band through its realm's admin node, then over OTLP", async ({ as }) => {
  const aud = await as("aud")
  const mgr = await as("mgr")
  for (const [name, n] of Object.entries(load().nodes)) {
    const path = `/realms/${n.realmId}/nodes/${n.id}/telemetry`
    await eventually(`${name} answers in-band`, async () => {
      const { body } = await call(aud, "GET", path)
      return body.telemetry.source === "in-band" && body.telemetry.uptimeSeconds > 0
    }, 90_000)
    await eventually(`${name} exports over OTLP`, async () => (await call(aud, "GET", path)).body.telemetry.otlpLastSeen, 90_000)
  }

  await mgr.goto("/protect/telemetry")
  await mgr.getByRole("combobox", { name: /^Realm/ }).selectOption(load().realms.office)
  await expect(mgr.getByRole("region", { name: "office now" })).toBeVisible()
  await evidence(mgr, "17-telemetry-overview")
  const rows = mgr.locator("[data-slot=card]").filter({ has: mgr.getByRole("heading", { name: /^Current readings/ }) }).locator("tbody tr")
  await expect(rows.filter({ hasText: "client" }).first()).toContainText("in-band")
  await expect(mgr.getByRole("button", { name: "Open client" })).toBeVisible()
  await evidence(mgr, "18-telemetry-nodes")
})

test("a node's panel shows it now, as gauges, and over time, as charts", async ({ as }) => {
  const client = node("client")
  const aud = await as("aud")
  const mgr = await as("mgr")
  await eventually("client's connections have history", async () => {
    const { body } = await call(aud, "GET", `/realms/${client.realmId}/nodes/${client.id}/metrics?range=1h`)
    const connections = body.charts?.find((c: { id: string }) => c.id === "connections")
    return (connections?.series?.[0]?.points?.length ?? 0) >= 2
  }, 120_000)

  const panel = await openNode(mgr, "office", "client")
  await expect(panel.getByText(/^In-band · answered/)).toBeVisible()
  await expect(panel.getByRole("region", { name: "Connectivity" })).toBeVisible()
  await expect(panel.getByRole("region", { name: "Traffic" })).toBeVisible()
  await evidence(mgr, "19-node-gauges")

  await panel.getByRole("button", { name: "History" }).click()
  const history = panel.getByRole("region", { name: "History" })
  // A line drawn through two points or more. Not toBeVisible: a series that
  // held steady draws a flat line, which has no height, and Playwright counts
  // a box with no height as hidden.
  await expect(history.locator(".recharts-line-curve").first()).toHaveAttribute("d", /^M[^M]*L/)
  await expect(history.getByText("Connections", { exact: true })).toBeVisible()
  await evidence(mgr, "20-node-history")

  // And the realm's last hour, summed, on the telemetry page.
  const { body } = await call(aud, "GET", `/realms/${client.realmId}/telemetry/hour`)
  expect(body.prometheus).toBe("ok")
  expect(body.connections.length).toBeGreaterThan(0)

  // Each node's line on its row: every node's connections in one read for the realm, by node id.
  const series = await call(aud, "GET", `/realms/${client.realmId}/telemetry/series?range=1h`)
  expect(series.body).toMatchObject({ prometheus: "ok", range: "1h" })
  expect(series.body.nodes[client.id].length).toBeGreaterThanOrEqual(2)
})

test("its flows: who it talks to, on what, filtered on real traffic", async ({ as }) => {
  const client = node("client")
  const aud = await as("aud")
  const mgr = await as("mgr")
  await eventually("client's flows to web and db", async () => {
    const { body } = await call(aud, "GET", `/realms/${client.realmId}/nodes/${client.id}/flows?window=15m`)
    const flows = (body.flows ?? []) as { peerName: string; transport: string; port: string | null; outBytes: number }[]
    return (
      flows.some((f) => f.peerName === "web" && f.transport === "tcp" && f.port === "80" && f.outBytes > 0) &&
      flows.some((f) => f.peerName === "db" && f.transport === "tcp" && f.port === "5432" && f.outBytes > 0)
    )
  }, 150_000)

  const panel = await openNode(mgr, "office", "client")
  await panel.getByRole("tab", { name: "Flows" }).click()
  const rows = panel.getByRole("region", { name: "Flows" }).locator("tbody tr")
  await expect(rows.filter({ hasText: "web" }).filter({ hasText: "port 80" }).first()).toBeVisible()
  await evidence(mgr, "21-node-flows")

  // By protocol, by peer, by text.
  await panel.getByRole("tab", { name: /^tcp/ }).click()
  await expect(rows.filter({ hasNotText: "tcp" })).toHaveCount(0)
  await panel.getByRole("tab", { name: /^All/ }).click()
  const peers = panel.getByRole("combobox", { name: "Filter flows by peer" })
  await peers.selectOption((await peers.locator("option", { hasText: /^db / }).getAttribute("value"))!)
  await expect(rows.first()).toBeVisible()
  await expect(rows.filter({ hasNotText: "db" })).toHaveCount(0)
  await panel.getByRole("button", { name: "Clear filters" }).first().click()
  await panel.getByRole("searchbox", { name: "Search flows" }).fill("5432")
  await expect(rows.first()).toContainText("db")
  await expect(rows.filter({ hasNotText: "5432" })).toHaveCount(0)
  await evidence(mgr, "22-node-flows-searched")

  // The realm's largest flows, across its members, on the Telemetry page.
  await mgr.keyboard.press("Escape")
  await mgr.goto(`/protect/telemetry?realm=${client.realmId}&window=15m`)
  const largest = mgr.locator("[data-slot=card]").filter({ has: mgr.getByRole("heading", { name: /^Largest flows/ }) })
  await expect(largest.locator("tbody tr").filter({ hasText: "client" }).filter({ hasText: "web" }).first()).toBeVisible()
  await evidence(mgr, "22-realm-flows")
})

test("lab-1 sees lab-2's DNS questions; lab-2 itself exports no flow records", async ({ as }) => {
  const lab1 = node("lab-1")
  const aud = await as("aud")
  const mgr = await as("mgr")
  await eventually("lab-1's flows from lab-2 on udp/53", async () => {
    const { body } = await call(aud, "GET", `/realms/${lab1.realmId}/nodes/${lab1.id}/flows?window=15m`)
    return (body.flows ?? []).some((f: { peerName: string; transport: string; port: string | null }) => f.peerName === "lab-2" && f.transport === "udp" && f.port === "53")
  }, 150_000)

  const lab1Panel = await openNode(mgr, "lab", "lab-1")
  await lab1Panel.getByRole("tab", { name: "Flows" }).click()
  await expect(lab1Panel.getByRole("region", { name: "Flows" }).locator("tbody tr").filter({ hasText: "lab-2" }).first()).toBeVisible()
  await evidence(mgr, "23-lab-1-flows")

  const lab2 = node("lab-2")
  const { body } = await call(aud, "GET", `/realms/${lab2.realmId}/nodes/${lab2.id}/flows?window=15m`)
  expect(body.exportsFlows).toBe(false)
  const panel = await openNode(mgr, "lab", "lab-2")
  await panel.getByRole("tab", { name: "Flows" }).click()
  await expect(panel.getByText(/This node does not export flow records/)).toBeVisible()
  await evidence(mgr, "24-lab-2-no-flow-records")
})

test("a user reads only their owned nodes, can download their manifest, and never sees flows or unowned nodes", async ({ as }) => {
  const client = node("client")
  const web = node("web")
  const usr = await as("usr")
  const mgr = await as("mgr")
  const usrMe = (await call(usr, "GET", "/auth/me")).body as { subject: string }
  // Before ownership assignment, usr cannot see client (404).
  expect((await call(usr, "GET", `/realms/${client.realmId}/nodes/${client.id}`)).status).toBe(404)
  // A manager answers only for the users who own a node in their realms: usr owns none yet,
  // so is not in the manager's owner directory. The admin hands client to usr from theirs.
  const listsUsr = async (page: typeof mgr) => {
    const owners = await call(page, "GET", "/accounts/owners")
    expect(owners.status).toBe(200)
    return (owners.body as { id: string }[]).some((o) => o.id === usrMe.subject)
  }
  expect(await listsUsr(mgr)).toBe(false)
  const admin = await as("sysadmin")
  expect(await listsUsr(admin)).toBe(true)
  expect((await call(admin, "PATCH", `/realms/${client.realmId}/nodes/${client.id}`, { owner: usrMe.subject })).status).toBe(200)
  // From then on usr is the manager's to answer for.
  expect(await listsUsr(mgr)).toBe(true)

  const panel = await openNode(usr, "office", "client")
  await expect(panel.getByText(/^In-band · answered/)).toBeVisible()
  await expect(panel.getByRole("tab", { name: "Flows" })).toHaveCount(0)
  await expect(panel.getByRole("button", { name: "Download manifest" })).toBeVisible()
  await evidence(usr, "25-node-as-user")
  expect((await call(usr, "GET", `/realms/${client.realmId}/nodes/${client.id}/flows`)).status).toBe(403)
  expect((await call(usr, "GET", `/realms/${client.realmId}/nodes/${client.id}/in-band`)).status).toBe(200)
  expect((await call(usr, "GET", `/realms/${client.realmId}/nodes/${client.id}/manifest`)).status).toBe(200)
  // Unowned node in the same realm remains hidden (404).
  expect((await call(usr, "GET", `/realms/${web.realmId}/nodes/${web.id}`)).status).toBe(404)
  expect((await call(usr, "GET", `/realms/${web.realmId}/nodes/${web.id}/manifest`)).status).toBe(404)
})
