import { readFile } from "node:fs/promises"
import type { Page } from "@playwright/test"

import { asRole, expect, isMobile, openPage, sidebar, tabBar, test } from "./fixtures"

/**
 * Discover's reports over the fixture fleet: the readiness report, its scope
 * chosen on its card and opened as a document the browser prints; the CBOM and
 * the inventory CSV as one matrix by realm; and every certificate, as links
 * the browser saves over the same choices. lab has no record yet.
 */

const downloads = (page: Page) => page.getByRole("region", { name: "Inventory exports", exact: true })
const file = (page: Page, name: string) => downloads(page).getByRole("link", { name, exact: true })
const card = (page: Page) => page.getByRole("region", { name: "Readiness report", exact: true })
const report = (page: Page) => page.getByRole("article", { name: "Readiness report" })
const choose = (page: Page, list: string, tab: string) => card(page).getByRole("tablist", { name: list }).getByRole("tab", { name: tab }).click()

test("the card chooses the report's scope, and the exports follow it", async ({ page }) => {
  await page.goto("/discover/reports?realm=office")
  await expect(page.getByRole("heading", { level: 1, name: "Reports" })).toBeVisible()
  await expect(card(page).getByRole("combobox", { name: "Realm of the report" })).toHaveValue("office")
  await expect(card(page)).toContainText("office · 7 days · NIST / OMB · to 23 Sep 2026 · all traffic")
  await expect(card(page)).toContainText("Opening one is recorded under your name.")
  await expect(card(page).getByRole("link", { name: "Open report" })).toHaveAttribute("href", "/discover/reports/readiness?realm=office")
  await expect(file(page, "Download office CBOM")).toHaveAttribute("href", "/api/guardian/realms/office/inventory/cbom?window=7d&source=all&policy=nist")
  await expect(file(page, "Download office inventory CSV")).toHaveAttribute("href", "/api/guardian/realms/office/inventory/csv?window=7d&source=all&policy=nist")
  await expect(page.getByRole("link", { name: "Download the certificates CSV" })).toHaveAttribute("href", "/api/guardian/pki/certificates/export.csv")

  // Each choice lands in the address, the report's link and every export.
  await choose(page, "Policy", "CNSA 2.0")
  await choose(page, "Window", "30 days")
  await choose(page, "Network", "Overlay")
  await expect(page).toHaveURL(/\/discover\/reports\?realm=office&window=30d&source=overlay&policy=cnsa$/)
  await expect(card(page).getByRole("link", { name: "Open report" })).toHaveAttribute(
    "href",
    "/discover/reports/readiness?realm=office&window=30d&source=overlay&policy=cnsa"
  )
  await expect(file(page, "Download office CBOM")).toHaveAttribute("href", "/api/guardian/realms/office/inventory/cbom?window=30d&source=overlay&policy=cnsa")
  await expect(downloads(page)).toContainText("30 days to 23 Sep 2026 · CNSA 2.0 · overlay")

  // The realm is the console's scope, as the top bar chooses it.
  await card(page).getByRole("combobox", { name: "Realm of the report" }).selectOption("all")
  await expect(page).toHaveURL(/\/discover\/reports\?realm=all&window=30d&source=overlay&policy=cnsa$/)
  await expect(card(page).getByRole("link", { name: "Open report" })).toHaveAttribute(
    "href",
    "/discover/reports/readiness?realm=all&window=30d&source=overlay&policy=cnsa"
  )

  const [download] = await Promise.all([page.waitForEvent("download"), file(page, "Download all realms CBOM").click()])
  expect(download.suggestedFilename()).toBe("pqc-all-realms-2026-09-23-cbom.json")
})

test("the certificates CSV is the API's: named for the day, every column, each cell escaped", async ({ page, baseURL }) => {
  await page.goto("/discover/reports")
  // The page's own reads first: they settle which fixture fleet this browser holds.
  await expect(page.getByRole("region", { name: "Certificates", exact: true })).toContainText("certificates-2026-09-23.csv")
  // A certificate whose name a spreadsheet would run as a formula, comma and all.
  const issued = await page.request.post("/api/guardian/pki/certificates", {
    headers: { origin: new URL(baseURL!).origin },
    data: { authorityId: "a7c1e2d4-5b6f-4a81-9c0d-1e2f3a4b5c01", algorithm: "ml-dsa-65", passphrase: "a passphrase", commonName: "=SUM(1,2)", names: ["a.example.gov"], profile: "server" },
  })
  expect(issued.ok()).toBe(true)

  const csv = page.getByRole("link", { name: "Download the certificates CSV" })
  await expect(csv).toHaveAttribute("title", "certificates-2026-09-23.csv")
  await expect(page.getByRole("region", { name: "Certificates", exact: true })).toContainText("certificates-2026-09-23.csv")
  const [download] = await Promise.all([page.waitForEvent("download"), csv.click()])
  expect(download.suggestedFilename()).toBe("certificates-2026-09-23.csv")
  const [header, ...lines] = (await readFile((await download.path())!, "utf8")).trimEnd().split("\r\n")
  expect(header).toBe(
    "serial,common_name,names,used_by,key,key_class,authentication,issuer,not_before,not_after,status,revoked_at,revocation_reason,key_origin,issued_at,issued_by,served_on"
  )
  expect(lines.find((l) => l.includes("SUM"))).toMatch(/^[0-9A-F:]+,"'=SUM\(1,2\)",a\.example\.gov,server,ML-DSA-65,/)
  // Served where the probe found it, as the API lists the endpoints.
  expect(lines.find((l) => l.startsWith("41:24:71:9C"))).toMatch(/,intranet\.office\.example\.gov:443$/)
})

test("every realm: the API's one CBOM, and a CSV for each realm", async ({ page }) => {
  await page.goto("/overview")
  await openPage(page, "Discovery", "Reports")
  await expect(page).toHaveURL(/\/discover\/reports$/)
  await expect(card(page).getByRole("combobox", { name: "Realm of the report" })).toHaveValue("all")
  await expect(card(page).getByRole("link", { name: "Open report" })).toHaveAttribute("href", "/discover/reports/readiness?realm=all")
  await expect(file(page, "Download all realms CBOM")).toHaveAttribute("href", "/api/guardian/inventory/cbom?window=7d&source=all&policy=nist")
  // A CSV covers one realm: across them there is none, and the row says where they are.
  await expect(downloads(page).getByRole("link", { name: /all realms inventory CSV/ })).toHaveCount(0)
  await expect(downloads(page).getByText("Per realm, below").filter({ visible: true })).toHaveCount(isMobile(page) ? 0 : 1)

  for (const realm of ["office", "field"]) {
    await expect(file(page, `Download ${realm} CBOM`)).toHaveAttribute("href", `/api/guardian/realms/${realm}/inventory/cbom?window=7d&source=all&policy=nist`)
    await expect(file(page, `Download ${realm} inventory CSV`)).toHaveAttribute("href", `/api/guardian/realms/${realm}/inventory/csv?window=7d&source=all&policy=nist`)
  }
  // Nothing recorded, nothing to export: said once, across its files.
  await expect(page.getByRole("link", { name: "Download lab CBOM" })).toHaveCount(0)
  await expect(page.getByText("Nothing to export").filter({ visible: true })).toHaveCount(1)
  // What every file is read against.
  await expect(downloads(page)).toContainText("Built from flow records of 9 of 17 nodes.")
})

test("the report opens as a document: its marking, its designation, its findings worst first, its roadmap", async ({ page }) => {
  await page.goto("/discover/reports?realm=office")
  await card(page).getByRole("link", { name: "Open report" }).click()
  await expect(page).toHaveURL(/\/discover\/reports\/readiness\?realm=office$/)
  await expect(page.getByRole("heading", { level: 1, name: "Readiness report" })).toBeVisible()
  await expect(page).toHaveTitle("Readiness report · Guardian")
  const doc = report(page)
  await expect(doc.getByRole("heading", { name: "Post-quantum readiness assessment: office" })).toBeVisible()

  // The profile's marking, at its top and foot.
  await expect(doc.getByRole("note", { name: "Marking" })).toHaveText(["CUI", "CUI"])
  // The cover's designation, in a report's usual words: its id, who it is for and who prepared it.
  const designation = doc.getByRole("definition").filter({ hasText: /^[0-9a-f]{8}-[0-9a-f]{4}-4/ })
  await expect(designation).toHaveCount(1)
  const id = await designation.innerText()
  for (const [term, value] of [
    ["Marking", "CUI"],
    ["Prepared for", "Northern Command"],
    ["Prepared by", "Rhea Okafor (r.okafor), Admin"],
    ["Generated", "23 Sep 2026, 05:48 UTC"],
    ["Scope", "Realm office · all traffic"],
    ["Policy and profile", "NIST / OMB · US DoD"],
  ])
    await expect(doc.getByRole("group", { name: "Designation" })).toContainText(`${term}${value}`)
  await expect(doc.getByRole("group", { name: "Designation" })).not.toContainText("Record")
  const control = doc.getByRole("table", { name: "Document control" })
  await expect(control).toContainText(`${id} (guardian-readiness-report/1)`)
  // Who may read it, and that each copy opened is logged, where a document says so.
  await expect(control).toContainText("DistributionAs the marking allows.")
  await expect(control).toContainText("Access recordEach copy opened is logged under its own ID in guardian's evidence downloads.")

  // The overall rating: the worst open finding, and the share; nothing scored.
  await expect(doc).toContainText("Overall rating: Critical.")
  await expect(doc.getByRole("group", { name: "Figures" })).toContainText("Quantum-safe40%")

  // The findings, worst first, each numbered by its code.
  const ids = (isMobile(page) ? doc.getByRole("list", { name: "Findings" }) : doc.getByRole("table", { name: "Findings" })).getByRole(
    isMobile(page) ? "listitem" : "row"
  )
  await expect(ids.filter({ hasText: /PQ-\d\d/ })).toHaveText([/PQ-02/, /PQ-03/, /PQ-07/, /PQ-08/, /PQ-09/, /PQ-11/, /PQ-12/])
  await expect(doc.getByRole("region", { name: "PQ-03 · RSA key transport" })).toContainText(
    "The client encrypted the session keys with the server's RSA key instead of agreeing them in an ephemeral key exchange."
  )
  // A guardian-wide finding says so.
  await expect(doc.getByRole("region", { name: "PQ-11 · Quantum-vulnerable signatures" })).toContainText("guardian-wide, whatever the realm")

  // The roadmap: now, then the profile's deadlines; each step and when it is due.
  const steps = doc.getByRole("table", { name: "Steps" })
  await expect(steps.getByRole("row").nth(1)).toContainText(/S-01.*Now/)
  await expect(steps).toContainText("Re-issue 2 certificates and 1 endpoint on ML-DSA keys")
  // An application is named in mono, apart from the nodes it runs on.
  const client = steps.getByRole("row").filter({ hasText: /^S-08/ })
  await expect(client).toContainText("Update node on 2 nodes")
  await expect(client.locator(".font-mono").filter({ hasText: /^node$/ })).toHaveCount(1)
  // What was left out, and why, in plain words.
  await expect(doc.getByRole("table", { name: "Out of scope" })).toContainText("ws-ops-03Commissioned to observe, but no flow records have arrived yet.")
  await expect(doc.getByRole("table", { name: "Out of scope" })).toContainText("Outside the selected scope: this report covers one realm.")
  await expect(steps.getByRole("row").last()).toContainText("By 31 Dec 2031")
  if (isMobile(page)) await expect(doc.getByRole("list", { name: "Deadlines" })).toContainText("2 Jan 2030 · TLS 1.3 required")
  else await expect(doc.getByRole("img", { name: /^Now; then TLS 1\.3 required 2 Jan 2030, Post-quantum key establishment 31 Dec 2030/ })).toBeVisible()
  // The full pair list is the files, named.
  await expect(doc).toContainText("pqc-office-2026-09-23-cbom.json (CycloneDX 1.6)")
})

test("the summary opens with the overall rating and what it means, and counts what the figures count", async ({ page }) => {
  await page.goto("/discover/reports/readiness?realm=office")
  const doc = report(page)
  const verdict = doc.getByRole("note", { name: "Overall rating" })
  await expect(verdict).toHaveText(
    "Overall rating: Critical. Realm office is not ready for post-quantum cryptography: 4 of its service pairs have weaknesses an attacker can exploit today, without a quantum computer."
  )
  // The pairs, then guardian's own endpoints and certificates, apart: together the figures.
  await expect(doc.getByRole("region", { name: "1 · Executive summary" })).toContainText(
    "Of the 30 service pairs that use a cryptographic protocol, 12 (40%) are already quantum-safe. 4 are critical, 11 high and 1 medium, and 2 could not be assessed. " +
      "1 pair carries no cryptographic protocol. " +
      "Guardian's own TLS endpoints and certificates add 1 high and 3 medium. The overall rating is the severity of the worst open finding."
  )
  // The bar under the figures counts the pairs alone, and says so.
  await expect(doc.getByText("Service pairs by rating", { exact: true })).toBeVisible()
  const figures = doc.getByRole("group", { name: "Figures" })
  for (const [, value, of] of [
    ["Critical", "4", "4 pairs"],
    ["High", "12", "11 pairs · 1 endpoint"],
    ["Medium", "4", "1 pair · 2 certificates · 1 endpoint"],
  ])
    await expect(figures.getByRole("definition").filter({ has: page.getByText(of, { exact: true }) })).toHaveText(`${value}${of}`)
  await expect(figures).toContainText(/Critical4.*High12.*Medium4/)

  // A realm with nothing weak today says what it is open to instead, and whose.
  await page.goto("/discover/reports/readiness?realm=field")
  await expect(report(page).getByRole("note", { name: "Overall rating" })).toHaveText(
    "Overall rating: High. Realm field is not ready for post-quantum cryptography: nothing assessed is weak today, but 2 service pairs and 2 of guardian's own TLS endpoints use a quantum-vulnerable key exchange, so traffic recorded now could be decrypted once a quantum computer exists. 1 service pair could not be assessed."
  )

  // A realm with no traffic: what is open is guardian's own, and no share of nothing.
  await page.goto("/discover/reports/readiness?realm=lab")
  const lab = report(page)
  await expect(lab.getByRole("note", { name: "Overall rating" })).toHaveText(
    "Overall rating: High. Realm lab is not ready for post-quantum cryptography: nothing is weak today, but 3 of guardian's own TLS endpoints use a quantum-vulnerable key exchange, so traffic recorded now could be decrypted once a quantum computer exists."
  )
  await expect(lab.getByRole("region", { name: "1 · Executive summary" })).toContainText("No service pair in scope used a cryptographic protocol.")
  await expect(lab.getByRole("group", { name: "Figures" }).getByRole("definition").nth(1)).toHaveText("—")

  // Every realm is the deployment, not each realm.
  await page.goto("/discover/reports/readiness?realm=all")
  await expect(report(page).getByRole("note", { name: "Overall rating" })).toContainText("Overall rating: Critical. The deployment is not ready for post-quantum cryptography: ")
})

test("the rating says what medium and clear mean, and clear never hides what could not be assessed", async ({ page }) => {
  const as = (level: string, summary: object = {}) =>
    page.route("**/api/guardian/realms/lab/inventory/report*", async (route) => {
      const response = await route.fetch()
      const body = (await response.json()) as { posture: object; summary: object }
      await route.fulfill({ response, json: { ...body, posture: { ...body.posture, level }, summary: { ...body.summary, ...summary } } })
    })
  await as("medium")
  await page.goto("/discover/reports/readiness?realm=lab")
  await expect(report(page).getByRole("note", { name: "Overall rating" })).toHaveText(
    "Overall rating: Medium. Realm lab has no quantum-vulnerable key exchange, but 2 certificates guardian issued and 1 of guardian's own TLS endpoints fall short of the standard the policy requires or rely on a quantum-vulnerable signature."
  )
  await page.unrouteAll()
  // One of each reads as one.
  await page.route("**/api/guardian/realms/lab/inventory/report*", async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as { posture: { open: object; cryptographic: number; safe: number }; summary: object }
    await route.fulfill({
      response,
      json: { ...body, posture: { ...body.posture, level: "critical", open: { ...body.posture.open, critical: 1 }, cryptographic: 1, safe: 1 }, summary: { ...body.summary, pairs: 1, safe: 1 } },
    })
  })
  await page.reload()
  await expect(report(page).getByRole("note", { name: "Overall rating" })).toContainText(": 1 of its service pairs has weaknesses")
  await expect(report(page).getByRole("region", { name: "1 · Executive summary" })).toContainText("Of the 1 service pair that uses a cryptographic protocol, 1 (100%) is already quantum-safe.")
  await page.unrouteAll()
  await as("clear", { unassessed: 2 })
  await page.reload()
  await expect(report(page).getByRole("note", { name: "Overall rating" })).toHaveText(
    "Overall rating: Clear. Nothing in scope is at risk, but 2 service pairs could not be assessed."
  )
  // Nor do medium and high: what they say is of the pairs assessed.
  await page.unrouteAll()
  await as("medium", { unassessed: 1 })
  await page.reload()
  await expect(report(page).getByRole("note", { name: "Overall rating" })).toHaveText(
    "Overall rating: Medium. Realm lab has no quantum-vulnerable key exchange among the pairs assessed, but 2 certificates guardian issued and 1 of guardian's own TLS endpoints fall short of the standard the policy requires or rely on a quantum-vulnerable signature. 1 service pair could not be assessed."
  )
  await page.unrouteAll()
  await as("high", { unassessed: 2, high: 1 })
  await page.reload()
  const high = report(page).getByRole("note", { name: "Overall rating" })
  await expect(high).toContainText("is not ready for post-quantum cryptography: nothing assessed is weak today, but 1 service pair")
  await expect(high).toContainText(/ once a quantum computer exists\. 2 service pairs could not be assessed\.$/)
})

test("the report says quantum-vulnerable wherever it means classical, and names the preparer's role one way", async ({ page }) => {
  // An example whose group was not recorded is named by its class: quantum-vulnerable, not classical.
  let service = ""
  await page.route("**/api/guardian/realms/office/inventory/report*", async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as { findings: { id: string; examples: { service: string; group: string | null; keyExchange: string }[] }[] }
    const pq07 = body.findings.find((f) => f.id === "PQ-07")!
    pq07.examples[0] = { ...pq07.examples[0], group: null, keyExchange: "classical" }
    service = pq07.examples[0].service
    await route.fulfill({ response, json: body })
  })
  await page.goto("/discover/reports/readiness?realm=office")
  await expect.poll(() => service).not.toBe("")
  const example = report(page).getByRole("region", { name: /^PQ-07 · / }).getByRole("row").filter({ hasText: service })
  await expect(example).toHaveCount(1)
  await expect(example).toContainText("· quantum-vulnerable")
  const doc = report(page)
  await expect(doc.getByRole("table", { name: "Rating criteria" })).toContainText("A quantum-vulnerable key exchange")
  expect(await doc.innerText()).not.toMatch(/\bclassical\b/i)
  await expect(doc.getByRole("table", { name: "Document control" }).getByRole("row", { name: /^Generated by/ })).toHaveText(/, Admin$/)
  await expect(doc.getByRole("group", { name: "Designation" })).toContainText("Prepared byRhea Okafor (r.okafor), Admin")
  // The cover's last field takes the whole row, with no empty half beside it.
  if (!isMobile(page)) {
    const grid = (await doc.getByRole("group", { name: "Designation" }).locator("dl").boundingBox())!
    const last = (await doc.getByRole("group", { name: "Designation" }).locator("dl > div").last().boundingBox())!
    expect(Math.abs(last.width - grid.width)).toBeLessThan(3)
  }
})

test("its sections and a finding's fields carry the names security reports use", async ({ page }) => {
  await page.goto("/discover/reports/readiness?realm=office")
  const doc = report(page)
  for (const name of ["Top priorities", "Already in good shape", "Out of scope", "Method", "Rating criteria (NIST / OMB policy)", "Limitations"])
    await expect(doc.getByRole("heading", { level: 3, name, exact: true })).toBeVisible()
  await expect(doc.getByRole("table", { name: "Out of scope" })).toBeVisible()
  await expect(doc.getByRole("table", { name: "Rating criteria" }).getByRole("columnheader")).toHaveText(["Severity", "Criteria", "Fix by"])

  if (!isMobile(page))
    await expect(doc.getByRole("table", { name: "Findings" }).getByRole("columnheader")).toHaveText(["ID", "Finding", "Severity", "Count", "Change needed on", "Steps"])
  const finding = doc.getByRole("region", { name: /^PQ-03 · / })
  await expect(finding.getByRole("term")).toHaveText(["Affected", "Description", "Risk", "Recommendation", "Change needed on", "Fix by", "How to verify"])
  await expect(finding.getByRole("columnheader")).toHaveText(["Service", "Seen by", "Negotiated", "Assessment"])
  // Each name holds what it held before.
  await expect(finding.getByRole("definition").nth(1)).toContainText("session keys")
  await expect(finding.getByRole("definition").nth(4)).toHaveText("Server")
})

test("a finding's steps read as a count and ranges, never a wall of ids, in the summary and its recommendation", async ({ page }) => {
  await page.goto("/discover/reports/readiness?realm=all")
  const doc = report(page)
  // PQ-07 has fourteen steps in a row, PQ-08 three apart, PQ-02 two in a row.
  const said = { "PQ-07": "14 steps: S-05 to S-18", "PQ-08": "S-02, S-10, S-13", "PQ-02": "S-03, S-04" }
  if (isMobile(page)) {
    const list = doc.getByRole("list", { name: "Findings" })
    for (const [id, steps] of Object.entries(said))
      await expect(list.getByRole("listitem").filter({ hasText: id })).toContainText(` · ${steps}`)
  } else {
    const rows = doc.getByRole("table", { name: "Findings" }).getByRole("row")
    for (const [id, steps] of Object.entries(said))
      await expect(rows.filter({ hasText: id }).getByRole("cell").last()).toHaveText(steps)
  }
  const recommendation = (id: string) => doc.getByRole("region", { name: new RegExp(`^${id} · `) }).getByRole("definition").nth(3)
  await expect(recommendation("PQ-07")).toContainText(/^14 steps \(S-05 to S-18\): \S/)
  await expect(recommendation("PQ-08")).toContainText(/^S-02, S-10, S-13: \S/)
  // The roadmap still names every step in full.
  const ids = Array.from({ length: 19 }, (_, i) => `S-${String(i + 1).padStart(2, "0")}`)
  const roadmap = doc.getByRole("table", { name: "Steps" })
  await expect(roadmap.getByRole("row")).toHaveCount(20)
  await expect(roadmap.locator("tbody tr td:first-child")).toHaveText(ids)
  await expect(roadmap.locator("tbody tr").filter({ hasText: /^S-02/ }).getByRole("cell").nth(3)).toHaveText("PQ-03, PQ-08")
})

test("a step id is never split across two lines in the findings summary", async ({ page }) => {
  // The table's narrow Steps column is where ids wrap; a phone's list line is too short on the fixture to wrap.
  test.skip(isMobile(page), "the phone's list line does not wrap on the fixture")
  await page.setViewportSize({ width: 800, height: 900 })
  await page.goto("/discover/reports/readiness?realm=all")
  const table = report(page).getByRole("table", { name: "Findings" })
  await expect(table).toContainText("S-02, S-10, S-13")
  const { split, wrapped } = await table.evaluate((root) => {
    const count = (r: Range) => new Set([...r.getClientRects()].map((b) => Math.round(b.top))).size
    const out: string[] = []
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let n = walk.nextNode(); n; n = walk.nextNode())
      for (const m of n.textContent!.matchAll(/S-\d+/g)) {
        const r = document.createRange()
        r.setStart(n, m.index!)
        r.setEnd(n, m.index! + m[0].length)
        if (count(r) > 1) out.push(m[0])
      }
    // The column did wrap: PQ-07's steps take more than one line, so there were ids to split.
    const cell = [...root.querySelectorAll("tr")].find((tr) => tr.textContent!.includes("PQ-07"))!.querySelector("td:last-child")!
    const all = document.createRange()
    all.selectNodeContents(cell)
    return { split: out, wrapped: count(all) }
  })
  expect(split).toEqual([])
  expect(wrapped).toBeGreaterThan(1)
})

test("the report names what the observer named: a tunnel to replace, and encryption it cannot read", async ({ page }) => {
  await page.goto("/discover/reports/readiness?realm=field")
  const doc = report(page)
  await expect(doc.getByRole("heading", { name: "Post-quantum readiness assessment: field" })).toBeVisible()
  const classical = doc.getByRole("region", { name: /^PQ-07 · / })
  await expect(classical).toContainText("vpn.partner.example.net:51820 · wireguard-go")
  await expect(classical).toContainText("WireGuard · x25519")
  const unreadable = doc.getByRole("region", { name: "PQ-13 · Encryption the observer cannot read" })
  await expect(unreadable).toContainText("10.30.0.20:1433 · sqlcmd · SQL Server")
  await expect(unreadable).toContainText("not readable")
  await expect(doc.getByRole("table", { name: "Steps" })).toContainText("Replace the WireGuard tunnel to vpn.partner.example.net:51820 with VeilNet")
})

test("under CNSA 2.0 an example's assessment says why ML-KEM-768 falls short, as the API says it", async ({ page }) => {
  await page.goto("/discover/reports/readiness?realm=office&policy=cnsa")
  const pq10 = report(page).getByRole("region", { name: /^PQ-10 · / })
  await expect(pq10.getByRole("row").filter({ hasText: "ML-KEM-768" }).first()).toContainText(
    "X25519MLKEM768 uses ML-KEM-768 (FIPS 203), a NIST standard, but CNSA 2.0 requires ML-KEM-1024."
  )
  await expect(pq10).not.toContainText("The key exchange used X25519MLKEM768")
})

test("each view is one read, recorded under an id of its own", async ({ page }) => {
  const reads: string[] = []
  page.on("request", (r) => {
    if (r.url().includes("/inventory/report")) reads.push(r.url())
  })
  await page.clock.install()
  await page.goto("/discover/reports/readiness?realm=office&policy=cnsa")
  const id = report(page).getByRole("definition").filter({ hasText: /^[0-9a-f]{8}-[0-9a-f]{4}-4/ })
  await expect(id).toBeVisible()
  const first = await id.innerText()
  await expect(report(page)).toContainText("Post-quantum, but below CNSA 2.0")
  // Past the console's staleTime and back to the window, the page's other
  // reads are asked again, and the report's is not.
  await page.clock.fastForward("02:00")
  await Promise.all([
    page.waitForResponse((r) => r.url().includes("/api/guardian/") && !r.url().includes("/inventory/report")),
    page.evaluate(() => window.dispatchEvent(new Event("visibilitychange"))),
  ])
  expect(reads).toEqual([expect.stringMatching(/\/api\/guardian\/realms\/office\/inventory\/report\?window=7d&source=all&policy=cnsa$/)])

  // Another view is another report.
  await page.reload()
  await expect(id).toBeVisible()
  expect(await id.innerText()).not.toBe(first)
  expect(reads).toHaveLength(2)

  // Every realm: the API's one read of them all.
  await page.goto("/discover/reports/readiness?realm=all")
  await expect(report(page).getByRole("heading", { name: "Post-quantum readiness assessment: all realms" })).toBeVisible()
  expect(reads.at(-1)).toMatch(/\/api\/guardian\/inventory\/report\?window=7d&source=all&policy=nist$/)
})

test("it prints alone, marked on every page, and a dark console prints it light", async ({ page }) => {
  await page.goto("/discover/reports/readiness?realm=office")
  await expect(report(page).getByRole("heading", { name: "Post-quantum readiness assessment: office" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Print or save as PDF" })).toBeEnabled()

  // A dark console swaps to light as printing starts, and back after.
  await page.evaluate(() => document.documentElement.classList.add("dark"))
  await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")))
  await expect(page.locator("html")).not.toHaveClass(/\bdark\b/)
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")))
  await expect(page.locator("html")).toHaveClass(/\bdark\b/)
  await page.evaluate(() => document.documentElement.classList.remove("dark"))

  await page.emulateMedia({ media: "print" })
  await expect(report(page)).toBeVisible()
  await expect(page.getByRole("heading", { level: 1, name: "Readiness report" })).toBeHidden()
  await expect(page.locator("header").first()).toBeHidden()
  if (isMobile(page)) await expect(tabBar(page)).toBeHidden()
  else await expect(sidebar(page)).toBeHidden()
  // The marking repeats at the top and foot of every page; the screen's bands step aside.
  await expect(page.locator("[data-marking]").filter({ visible: true })).toHaveText(["CUI", "CUI"])
  await expect(report(page).getByRole("note", { name: "Marking" }).filter({ visible: true })).toHaveCount(0)

  // Several pages, as the browser saves them as a PDF: the marking on each is
  // the print media's bands above.
  const pdf = (await page.pdf({ format: "A4" })).toString("latin1")
  const pages = pdf.match(/\/Type\s*\/Page[^s]/g)?.length ?? 0
  expect(pages).toBeGreaterThan(5)
  expect(pages).toBeLessThan(30)
})

test("a user is told it is not theirs", async ({ page }) => {
  await asRole(page, "user")
  await page.goto("/discover/reports")
  await expect(page.getByText("Auditor or Manager role required")).toBeVisible()
  await expect(page.getByText("Reports are available to the Auditor, Manager and Admin roles.")).toBeVisible()
  await expect(page.getByRole("link", { name: "Open report" })).toHaveCount(0)

  const reads: string[] = []
  page.on("request", (r) => {
    if (r.url().includes("/inventory/report")) reads.push(r.url())
  })
  await page.goto("/discover/reports/readiness?realm=office")
  await expect(page.getByText("The readiness report is available to the Auditor, Manager and Admin roles.")).toBeVisible()
  await expect(report(page)).toHaveCount(0)
  expect(reads).toEqual([])
  // The API refuses it as well.
  expect((await page.request.get("/api/guardian/realms/office/inventory/report")).status()).toBe(403)
})
