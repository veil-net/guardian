import { readFileSync } from "node:fs"

import { call } from "./support/bff"
import { evidence, expect, test } from "./support/fixtures"
import { Machine } from "./support/machine"
import { node } from "./support/state"

/**
 * A machine coming back for a fresh credential -- conflux renews on its own
 * timer, and at a start when that is due; `conflux renew` asks now -- and the
 * record of it, which auditors read and users do not.
 */

// Each test builds on the one before: after a failure, the rest are skipped.
test.describe.configure({ mode: "serial" })
test("a machine renews, and the auditor's renewal record says so", async ({ as }) => {
  const client = node("client")
  const aud = await as("aud")
  // The node's own record, newest first: the realm's, asked for one node.
  const renewals = async () =>
    (await call(aud, "GET", `/realms/${client.realmId}/renewals/history?node=${client.id}`)).body.items as {
      id: string
      outcome: string
      sourceAddr: string | null
    }[]
  const before = (await renewals()).filter((r) => r.outcome === "renewed").length

  new Machine("client").must(["conflux", "renew"], { timeoutMs: 120_000 })

  const after = (await renewals()).filter((r) => r.outcome === "renewed")
  expect(after.length).toBe(before + 1)
  // Recorded with where it came from: the machine's own address, as caddy passed it on.
  expect(after[0].sourceAddr).toBeTruthy()
  // And in the realm's last day at a glance, which the console's figures read: one request per realm,
  // counted by the hour, with each node's latest attempt -- this one.
  const summary = (await call(aud, "GET", `/realms/${client.realmId}/renewals`)).body as {
    hours: { at: string; renewed: number; refused: number }[]
    latest: { id: string; nodeId: string; outcome: string }[]
    counts: Record<string, number>
  }
  expect(summary.hours).toHaveLength(24)
  expect(summary.hours.reduce((n, h) => n + h.renewed, 0)).toBeGreaterThanOrEqual(1)
  expect(summary.latest.find((r) => r.nodeId === client.id)).toMatchObject({ id: after[0].id, outcome: "renewed" })
  // And how many it has made, every outcome, counted to at most 1000: its sheet's Renewals tab says it.
  expect(summary.counts[client.id]).toBeGreaterThanOrEqual(after.length)

  // The whole record over a period, a page at a time, carrying on by cursor.
  const since = new Date(Date.now() - 24 * 3600_000).toISOString()
  const seen: string[] = []
  let next: string | null = null
  do {
    const query: string = `from=${encodeURIComponent(since)}&limit=1${next ? `&cursor=${next}` : ""}`
    const { status, body } = await call(aud, "GET", `/realms/${client.realmId}/renewals/history?${query}`)
    expect(status).toBe(200)
    expect(body.items.length).toBeLessThanOrEqual(1)
    seen.push(...(body.items as { id: string }[]).map((r) => r.id))
    next = body.next
  } while (next)
  expect(new Set(seen).size, "no row twice across pages").toBe(seen.length)
  expect(seen.length).toBeGreaterThanOrEqual(after.length)
  // And as a file, whole.
  const file = await call(aud, "GET", `/realms/${client.realmId}/renewals/history.csv?from=${encodeURIComponent(since)}`)
  expect(file.status).toBe(200)
  const lines = String(file.body).trim().split("\r\n")
  expect(lines[0]).toBe("at,node_id,node,outcome,reason,source_addr,presented_anchor_id")
  expect(lines.length - 1).toBe(seen.length)

  // Loaded afresh in Network UI as manager (/network/renewals is hidden from auditor).
  const mgr = await as("mgr")
  await mgr.goto("/network/renewals")
  const record = mgr.locator("table tbody tr").filter({ has: mgr.getByRole("button", { name: "Open client", exact: true }) })
  await expect(record.first()).toContainText("Renewed")
  await evidence(mgr, "26-renewals")

  // The realm's whole record as the API's file: one realm chosen, its link.
  await mgr.getByRole("combobox", { name: "Realm" }).selectOption(client.realmId)
  const [download] = await Promise.all([mgr.waitForEvent("download"), mgr.getByRole("link", { name: "Export CSV" }).click()])
  const csv = readFileSync((await download.path())!, "utf8")
  await download.delete()
  expect(csv.split("\r\n")[0]).toBe("at,node_id,node,outcome,reason,source_addr,presented_anchor_id")
  expect(csv).toContain(`,${client.id},client,renewed,`)
})

test("a user sees their owned fleet but not the renewal record", async ({ as }) => {
  const client = node("client")
  const usr = await as("usr")
  await usr.goto("/network/renewals")
  await expect(usr.getByText("Manager role required")).toBeVisible()
  await evidence(usr, "27-renewals-user-locked")
  expect((await call(usr, "GET", `/realms/${client.realmId}/renewals/history?node=${client.id}`)).status).toBe(403)
})
