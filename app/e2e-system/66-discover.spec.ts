import { readFileSync } from "node:fs"
import { join } from "node:path"

import { call } from "./support/bff"
import { SECRETS } from "./support/env"
import { evidence, expect, test } from "./support/fixtures"
import { load, node, person } from "./support/state"

/** The marking each profile gives a readiness report when GUARDIAN_REPORT_MARKING names none, as the API holds them. */
const MARKING: Record<string, string> = { "us-dod": "CUI", "au-ism": "OFFICIAL: Sensitive", "uk-mod": "OFFICIAL-SENSITIVE" }

/**
 * The fleet in one read: whose each machine is, where every machine in a
 * realm sits, the realm's largest flows, and every realm's CBOM in one file,
 * which Discover's overview and reports offer across every realm.
 *
 * web is handed to aud and back, so the specs after this one find it as the
 * commissioner left it.
 */

// Each test builds on the one before: after a failure, the rest are skipped.
test.describe.configure({ mode: "serial" })

test("a machine is its commissioner's, and a manager hands it on with a record", async ({ as }) => {
  const office = load().realms.office
  const web = node("web")
  const path = `/realms/${office}/nodes/${web.id}`
  const mgr = await as("mgr")

  const before = await call(mgr, "GET", path)
  expect(before.status).toBe(200)
  const commissioner = before.body.owner as { subject: string; username: string | null }
  const people = Object.values(load().people)
  expect(people.map((p) => p.id), "the commissioner is one of the people made").toContain(commissioner.subject)

  // A manager hands a machine only to a user who owns a node in a realm they operate (usr owns
  // client since 60), or keeps it: never to an auditor, an admin or another manager.
  expect((await call(mgr, "PATCH", path, { owner: person("aud").id })).status).toBe(403)
  const usr = person("usr")
  const handed = await call(mgr, "PATCH", path, { owner: usr.id })
  expect(handed.status).toBe(200)
  expect(handed.body.owner).toEqual({ subject: usr.id, username: usr.username })

  const mine = await call(mgr, "GET", `/realms/${office}/nodes?owner=${usr.id}`)
  expect(mine.status).toBe(200)
  expect((mine.body as { id: string }[]).map((n) => n.id).sort()).toEqual([node("client").id, web.id].sort())

  // Recorded as a control event, from and to.
  const events = await call(await as("aud"), "GET", `/realms/${office}/control-events?limit=5`)
  const record = (events.body.items as { action: string; nodeId: string; details: Record<string, unknown> }[]).find(
    (e) => e.action === "owner-changed" && e.nodeId === web.id
  )
  expect(record?.details).toEqual({
    from: commissioner,
    to: { subject: usr.id, username: usr.username },
  })

  // The console lists it under its new owner, from the address.
  await mgr.goto(`/protect/nodes?owner=${usr.id}`)
  await expect(mgr.getByRole("combobox", { name: "Owner" })).toHaveValue(usr.id!)
  await expect(mgr.locator("table tbody tr")).toHaveCount(2)
  await expect(mgr.locator("table tbody tr").filter({ hasText: "web" })).toHaveCount(1)
  await evidence(mgr, "66-machines-by-owner")

  // Nobody who is not an account answers for a machine: not one of the manager's, and not there for the admin.
  expect((await call(mgr, "PATCH", path, { owner: "00000000-0000-4000-8000-000000000000" })).status).toBe(403)
  expect((await call(await as("sysadmin"), "PATCH", path, { owner: "00000000-0000-4000-8000-000000000000" })).status).toBe(404)

  // And back, as the commissioner left it.
  const back = await call(mgr, "PATCH", path, { owner: commissioner.subject })
  expect(back.status).toBe(200)
  expect(back.body.owner.subject).toBe(commissioner.subject)
})

test("an admin reads where every machine in a realm sits, in one read", async ({ as }) => {
  const office = load().realms.office
  const admin = await as("sysadmin")
  const { status, body } = await call(admin, "GET", `/realms/${office}/compartments`)
  expect(status).toBe(200)
  const rows = body as { nodeId: string; name: string; commissioned: string[] }[]
  const active = (await call(admin, "GET", `/realms/${office}/nodes?status=active`)).body as { id: string }[]
  expect(rows.map((r) => r.nodeId).sort()).toEqual(active.map((n) => n.id).sort())
  for (const r of rows) expect(Array.isArray(r.commissioned), r.name).toBe(true)

  // Access draws the same read: each machine where it sits, and the grid of who reaches whom.
  await admin.goto(`/protect/access?realm=${office}`)
  const compartments = admin.locator("[data-slot=card]").filter({ has: admin.getByRole("heading", { name: /^Compartments/ }) })
  await expect(compartments.locator("tbody tr")).toHaveCount(rows.length)
  await expect(admin.getByRole("table", { name: "Nodes in office that can exchange data" })).toBeVisible()
  await evidence(admin, "66-access")
})

test("an auditor reads a realm's largest flows, and every realm's CBOM in one file", async ({ as }) => {
  const { realms } = load()
  const aud = await as("aud")

  const flows = await call(aud, "GET", `/realms/${realms.office}/flows?window=24h&top=20`)
  expect(flows.status).toBe(200)
  expect(flows.body.window).toBe("24h")
  expect(["ok", "down", "none"]).toContain(flows.body.prometheus)
  if (flows.body.prometheus === "ok") expect((flows.body.flows as unknown[]).length).toBeLessThanOrEqual(20)

  const cbom = await call(aud, "GET", "/inventory/cbom?window=24h")
  expect(cbom.status).toBe(200)
  const bom = typeof cbom.body === "string" ? JSON.parse(cbom.body) : cbom.body
  expect(bom.bomFormat).toBe("CycloneDX")
  expect(bom.specVersion).toBe("1.6")
  const refs = (bom.components as { "bom-ref": string; type: string }[]).map((c) => c["bom-ref"])
  expect(new Set(refs).size, "every bom-ref is unique across realms").toBe(refs.length)
  const platforms = (bom.components as { type: string; name: string }[]).filter((c) => c.type === "platform")
  expect(platforms.map((p) => p.name)).toEqual(expect.arrayContaining(["office"]))
})

test("Discover reads every realm one at a time, sums them, and offers the one CBOM of them all", async ({ as }) => {
  const aud = await as("aud")
  const href = "/api/guardian/inventory/cbom?window=24h&source=all&policy=nist"

  await aud.goto("/discover?window=24h")
  await expect(aud.getByLabel("Realm")).toHaveValue("all")
  // office's nodes reported in 65: the sum has pairs in it.
  await expect(aud.getByRole("region", { name: "Readiness" })).toContainText(/\d+ of [1-9]\d* cryptographic pairs?/)
  await expect(aud.getByRole("link", { name: "Export CBOM" })).toHaveAttribute("href", href)
  await evidence(aud, "66-discover-overview")

  // The reports: the same file, and each realm's own, in one matrix by realm.
  await aud.goto("/discover/reports?window=24h")
  const exports = aud.getByRole("region", { name: "Inventory exports", exact: true })
  await expect(exports.getByRole("link", { name: "Download all realms CBOM", exact: true })).toHaveAttribute("href", href)
  const office = load().realms.office
  await expect(exports.getByRole("link", { name: "Download office CBOM", exact: true })).toHaveAttribute(
    "href",
    `/api/guardian/realms/${office}/inventory/cbom?window=24h&source=all&policy=nist`
  )
  await evidence(aud, "66-discover-reports")
  const file = await aud.request.get(href)
  expect(file.status()).toBe(200)
  expect(file.headers()["content-disposition"]).toMatch(/^attachment; filename=".+"$/)
  expect((await file.json()).bomFormat).toBe("CycloneDX")

  // The plan, worked out by the API from the same rows: its steps, each naming its pairs, and what the other policy moves.
  const plan = await call(aud, "GET", `/realms/${office}/inventory/plan?window=24h&source=all&policy=nist`)
  expect(plan.status).toBe(200)
  expect(plan.body).toMatchObject({ window: "24h", source: "all", policy: "nist", other: { policy: "cnsa" } })
  for (const step of plan.body.steps as { pairs: unknown[] }[]) expect(step.pairs.length).toBeGreaterThan(0)
  await aud.goto("/discover/plan?window=24h")
  await expect(aud.getByRole("heading", { level: 1, name: "Migration plan" })).toBeVisible()
  await expect(aud.getByRole("status").filter({ hasText: "Loading plan" })).toHaveCount(0)
  await evidence(aud, "66-discover-plan")
})

test("the readiness report carries the profile's marking, and each read is a record of its own", async ({ as }) => {
  const aud = await as("aud")
  const office = load().realms.office
  const env = readFileSync(join(SECRETS, ".env"), "utf8")
  const profile = /^GUARDIAN_PROFILE=(.*)$/m.exec(env)?.[1] ?? ""
  const override = /^GUARDIAN_REPORT_MARKING=(.*)$/m.exec(env)?.[1]?.trim()
  const marking = override || MARKING[profile]
  expect(marking, `a marking for ${profile}`).toBeTruthy()

  const first = await call(aud, "GET", `/realms/${office}/inventory/report?window=24h`)
  expect(first.status).toBe(200)
  expect(first.body).toMatchObject({ format: "guardian-readiness-report/1", marking, profile: { id: profile }, window: "24h" })
  // office's nodes reported in 65: it has pairs, and findings or none, numbered.
  expect(first.body.summary.pairs).toBeGreaterThan(0)
  for (const f of first.body.findings as { id: string }[]) expect(f.id).toMatch(/^PQ-\d\d$/)
  // Each read a fresh record, its id the row's: every realm's too.
  const all = await call(aud, "GET", "/inventory/report?window=24h")
  expect(all.status).toBe(200)
  expect(all.body.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  expect(all.body.id).not.toBe(first.body.id)
  expect(Date.parse(all.body.generatedAt)).toBeGreaterThanOrEqual(Date.parse(first.body.generatedAt))

  // The document the card opens: the marking at its top and foot, and its own id again.
  await aud.goto(`/discover/reports?realm=${office}&window=24h`)
  await aud.getByRole("region", { name: "Readiness report", exact: true }).getByRole("link", { name: "Open report" }).click()
  const doc = aud.getByRole("article", { name: "Readiness report" })
  await expect(doc.getByRole("note", { name: "Marking" })).toHaveText([marking, marking])
  const id = doc.locator("dd[data-report-id]")
  await expect(id).toHaveText(/^[0-9a-f]{8}-/)
  expect([first.body.id, all.body.id]).not.toContain(await id.innerText())
  await evidence(aud, "66-discover-readiness-report")
})
