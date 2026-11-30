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
 *   - it renews with its bearer, as a machine does;
 *   - it collects its manifest by the link its manager was shown, once;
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
  await form.getByRole("radio", { name: /^office/ }).check()
  await next.click()
  await form.getByLabel("Name", { exact: true }).fill(NAME)
  // What the node is: a computer unless said.
  await form.getByRole("radio", { name: /^Phone/ }).check()
  await next.click()
  // A phone's observer cannot yet run beside its tunnel: off unless asked for.
  await expect(form.getByRole("checkbox", { name: "Observe traffic" })).not.toBeChecked()
  await expect(form.getByRole("checkbox", { name: "Send telemetry" })).toBeChecked()
  await next.click()
  await evidence(mgr, "16a-commission-phone")
  await form.getByRole("button", { name: "Commission and sign" }).click()

  const shown = mgr.getByRole("dialog", { name: `${NAME} commissioned` })
  // Nothing to install with: a phone loads the document in KyberSpace.
  await expect(shown).toContainText("KyberSpace")
  await expect(shown).not.toContainText("conflux enrol")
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

test("the phone collects its manifest once by the link its manager is shown", async ({ as, request }) => {
  const mgr = await as("mgr")
  const links = `/realms/${phone.realmId}/nodes/${phone.id}/manifest-links`
  const issued = (await call(mgr, "POST", links)).body as { id: string; url: string; state: string }
  expect(issued.state).toBe("pending")
  // Where the phone asks, with its one-time bearer as the fragment, which no browser sends.
  const [address, bearer] = issued.url.split("#")
  expect(address).toBe(`https://${HOST}/nodes/${phone.id}/manifest`)
  expect(bearer.startsWith(`${phone.id}.`)).toBe(true)

  // A GET of the address, as a link preview makes: the console's own 404, and nothing spent.
  const preview = await request.get(`/nodes/${phone.id}/manifest`)
  expect(preview.status()).toBe(404)
  expect(preview.headers()["content-type"]).toContain("text/html")

  const collect = () => request.post(`/nodes/${phone.id}/manifest`, { headers: { Authorization: `Bearer ${bearer}` } })
  const collected = await collect()
  expect(collected.status()).toBe(200)
  // The document the manager downloaded: the same node, renewing at the same place.
  const doc = open(((await collected.json()) as { manifest: string }).manifest)
  expect(doc.renewalUrl).toBe(open(phone.manifest!).renewalUrl)
  expect(doc.relay).toBe(false)

  // Once: the same bearer again is refused as one nobody issued is.
  const again = await collect()
  expect(again.status()).toBe(403)
  expect(((await again.json()) as { message: string }).message).toBe("Not redeemable")

  // And the manager reads what became of it: collected, and from where.
  const status = (await call(mgr, "GET", `${links}/${issued.id}`)).body as { state: string; usedFrom: string | null }
  expect(status.state).toBe("collected")
  expect(status.usedFrom).toBeTruthy()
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
