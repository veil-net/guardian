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
  const renewals = async () =>
    (await call(aud, "GET", `/realms/${client.realmId}/nodes/${client.id}/renewals`)).body as {
      outcome: string
      sourceAddr: string | null
    }[]
  const before = (await renewals()).filter((r) => r.outcome === "renewed").length

  new Machine("client").must(["conflux", "renew"], { timeoutMs: 120_000 })

  const after = (await renewals()).filter((r) => r.outcome === "renewed")
  expect(after.length).toBe(before + 1)
  // Recorded with where it came from: the machine's own address, as caddy passed it on.
  expect(after[0].sourceAddr).toBeTruthy()
  // And in the realm's record, which is what the console reads: one request per realm.
  const realm = (await call(aud, "GET", `/realms/${client.realmId}/renewals`)).body as { nodeId: string; outcome: string }[]
  expect(realm.filter((r) => r.nodeId === client.id && r.outcome === "renewed")).toHaveLength(after.length)

  // Loaded afresh: the page this auditor opened before the renewal still holds the record as it was.
  await aud.goto("/renewals")
  const record = aud.locator("table tbody tr").filter({ has: aud.getByRole("button", { name: "client", exact: true }) })
  await expect(record.first()).toContainText("renewed")
  await evidence(aud, "26-renewals")

  const [download] = await Promise.all([aud.waitForEvent("download"), aud.getByRole("button", { name: "Export" }).click()])
  const csv = readFileSync((await download.path())!, "utf8")
  await download.delete()
  expect(csv.split("\r\n")[0]).toBe("When (UTC),Node,Realm,Outcome,Reason,Source,Presented AnchorID")
  expect(csv).toMatch(/,client,office,renewed,/)
})

test("a user sees the fleet but not the renewal record", async ({ as }) => {
  const client = node("client")
  const usr = await as("usr")
  await usr.getByRole("link", { name: "Renewals", exact: true }).first().click()
  await expect(usr.getByText("The renewal record needs guardian-auditor")).toBeVisible()
  await evidence(usr, "27-renewals-user-locked")
  expect((await call(usr, "GET", `/realms/${client.realmId}/nodes/${client.id}/renewals`)).status).toBe(403)
})
