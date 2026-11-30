import { readFileSync } from "node:fs"

import { call } from "./support/bff"
import { HOST } from "./support/env"
import { evidence, expect, test } from "./support/fixtures"
import { load } from "./support/state"

/**
 * A phone, running KyberSpace: commissioned by a manager in the console, into
 * the office realm beside the machines it is there to reach. No phone runs in
 * this suite, so what a phone does is done here as a phone does it -- over
 * HTTPS, through caddy, with nothing but what its manifest carries:
 *
 *   - its manifest is the file its manager downloads and shares with it,
 *     and guardian answers a phone nothing else of it;
 *   - it renews with its bearer, as a machine does;
 *   - and, never having started, it is away, which the console does not count
 *     against the fleet.
 *
 * Revoked at the end, so the specs after this one find the fleet 40-fleet left.
 * It adds no refused renewal on the way: the record's later readers count them.
 */

// Each test builds on the one before: after a failure, the rest are skipped.
test.describe.configure({ mode: "serial" })

const NAME = "phone-1"

/** What this spec carries from one test to the next. Never written anywhere. */
const phone: { id?: string; realmId?: string; anchorId?: string; manifest?: string } = {}

interface Document {
  kind: string
  relay?: boolean
  listenPort?: number
  useExit: boolean
  taints: string[]
  renewalUrl: string
  renewalSecret: string
  export?: { flows: boolean; resourceAttributes: Record<string, string> }
}

/** The document, for the request a phone makes with it. Its seed and secrets reach no `expect`. */
const open = (manifest: string) => JSON.parse(Buffer.from(manifest, "base64").toString("utf8")) as Document

test("a manager commissions a phone in the console, and is handed a manifest that relays for nobody", async ({ as }) => {
  const mgr = await as("mgr")
  await mgr.goto("/protect/nodes")

  await mgr.getByRole("button", { name: "Commission node" }).click()
  const form = mgr.getByRole("dialog", { name: "Commission node" })
  const next = form.getByRole("button", { name: "Next" })
  // Realm, identity, options, then the review that signs it.
  await form.getByRole("radio", { name: /^office/ }).check()
  await next.click()
  await form.getByLabel("Name", { exact: true }).fill(NAME)
  await next.click()
  // What the node is: a computer unless said.
  const device = form.getByRole("group", { name: "Device" })
  await expect(device.getByRole("radio", { name: /^Computer/ })).toBeChecked()
  await device.getByRole("radio", { name: /^Phone/ }).check()
  // A phone's observer cannot yet run beside its tunnel: off unless asked for.
  await expect(form.getByRole("checkbox", { name: "Observe traffic" })).not.toBeChecked()
  await expect(form.getByRole("checkbox", { name: "Send telemetry" })).toBeChecked()
  await next.click()
  await evidence(mgr, "16a-commission-phone")
  await form.getByRole("button", { name: "Commission and sign" }).click()

  const shown = mgr.getByRole("dialog", { name: `${NAME} commissioned` })
  // Nothing to install with: the file is shared with the phone, which loads
  // it in KyberSpace. No code to scan and no link: the file is the only way.
  await expect(shown.getByRole("region", { name: "Share the manifest" })).toBeVisible()
  await expect(shown.getByRole("region", { name: "Load it in KyberSpace" })).toBeVisible()
  await expect(shown).not.toContainText("conflux")
  const [download] = await Promise.all([
    mgr.waitForEvent("download"),
    shown.getByRole("button", { name: `Download ${NAME}.b64` }).click(),
  ])
  phone.manifest = readFileSync((await download.path())!, "utf8")
  await download.delete()

  const doc = open(phone.manifest)
  expect(doc.kind).toBe("anchor")
  expect(doc.relay, "a phone carries nobody's traffic").toBe(false)
  expect(doc.listenPort, "nobody dials a phone").toBeUndefined()
  expect(doc.useExit).toBe(false)
  expect(doc.renewalUrl).toMatch(new RegExp(`^https://${HOST.replace(".", "\\.")}/nodes/[0-9a-f-]{36}/credential$`))
  expect(doc.export?.flows).toBe(false)
  expect(doc.export?.resourceAttributes.guardian_kind).toBe("phone")

  await shown.getByRole("button", { name: "Done" }).click()
  await expect(shown).toBeHidden()

  const office = load().realms.office
  const nodes = (await call(mgr, "GET", `/realms/${office}/nodes?status=active`)).body as {
    id: string
    name: string
    kind: string
    anchorId: string
    flows: boolean
  }[]
  const made = nodes.find((n) => n.name === NAME)!
  expect(made).toMatchObject({ kind: "phone", flows: false })
  Object.assign(phone, { id: made.id, realmId: office, anchorId: made.anchorId })
})

test("the phone renews through caddy with its bearer, and the record says so", async ({ as, request }) => {
  const doc = open(phone.manifest!)
  // As a phone asks: no session, its bearer, the body the contract gives.
  const renewed = await request.post(`/nodes/${phone.id}/credential`, {
    headers: { Authorization: `Bearer ${doc.renewalSecret}` },
    data: { anchorId: phone.anchorId, taints: doc.taints },
  })
  expect(renewed.status()).toBe(200)
  const answer = (await renewed.json()) as { chain: string; notAfter: string; bootstrap: string[] }
  expect(answer.chain.length).toBeGreaterThan(0)
  expect(Date.parse(answer.notAfter)).toBeGreaterThan(Date.now())
  expect(answer.bootstrap).toContain("genesis-1:4700")
  // The time of the answer, which a node checks its clock by.
  expect(Math.abs(Date.now() - Date.parse(renewed.headers().date))).toBeLessThan(10 * 60_000)

  const aud = await as("aud")
  const history = (await call(aud, "GET", `/realms/${phone.realmId}/renewals/history?node=${phone.id}`)).body.items as {
    outcome: string
    sourceAddr: string | null
  }[]
  expect(history[0]).toMatchObject({ outcome: "renewed" })
  expect(history[0].sourceAddr).toBeTruthy()
})

test("the manifest again is its manager's to download and share, and no route of a phone's", async ({ as, request }) => {
  // No session, as a phone has none: caddy forwards a node its renewal alone,
  // and this is the console's own 404.
  const asked = await request.get(`/nodes/${phone.id}/manifest`)
  expect(asked.status()).toBe(404)
  expect(asked.headers()["content-type"]).toContain("text/html")

  const mgr = await as("mgr")
  const again = (await call(mgr, "GET", `/realms/${phone.realmId}/nodes/${phone.id}/manifest`)).body as { manifest: string }
  const doc = open(again.manifest)
  expect(doc.renewalUrl).toBe(open(phone.manifest!).renewalUrl)
  expect(doc.renewalSecret === open(phone.manifest!).renewalSecret, "the same bearer").toBe(true)
  expect(doc.relay).toBe(false)
})

test("a phone that has never started is away, and is not counted against the fleet", async ({ as }) => {
  const mgr = await as("mgr")
  await mgr.goto("/protect/nodes")
  const row = mgr.getByRole("row").filter({ hasText: NAME })
  await expect(row).toContainText("Away")
  await expect(row).toContainText("Phone")
  await evidence(mgr, "16b-phone-away")

  // Nothing about it needs anybody's attention.
  await mgr.goto("/protect")
  const attention = mgr.getByRole("region", { name: "Nodes needing attention" })
  await expect(attention).toBeVisible()
  await expect(attention).not.toContainText(NAME)
})

test("revoked, the phone leaves the fleet as 40-fleet made it", async ({ as }) => {
  // Its refusal at the next renewal is a machine's, which 90-lifecycle shows; a
  // refusal made here would be in the record every spec between reads.
  const mgr = await as("mgr")
  expect((await call(mgr, "DELETE", `/realms/${phone.realmId}/nodes/${phone.id}`)).status).toBe(200)

  const active = (await call(mgr, "GET", `/realms/${phone.realmId}/nodes?status=active`)).body as { name: string }[]
  expect(active.map((n) => n.name)).not.toContain(NAME)
})
