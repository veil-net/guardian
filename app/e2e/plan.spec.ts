import type { Page } from "@playwright/test"

import { asRole, closeScope, expect, expectRealm, openPage, openScope, test } from "./fixtures"

/**
 * The migration plan, worked out from office's inventory in the fixture fleet:
 * 15 pairs at critical or high risk, gathered into the changes that fix them
 * (one per server that must change, one per application), in two phases:
 * the 4 exposed now first, then the 11 open to harvest now, decrypt later,
 * each by the at-risk flows it fixes. Under CNSA 2.0, 11 of office's 12
 * quantum-safe pairs would no longer pass.
 */

const steps = (page: Page) => page.getByRole("region", { name: "Steps" })
const phase = (page: Page, name: RegExp) => steps(page).getByRole("list", { name })
const step = (page: Page, title: RegExp) => steps(page).getByRole("listitem").filter({ hasText: title })
/** A phase's shares, in its order: "<1%" reads as a half. */
const shares = async (page: Page, name: RegExp) =>
  (await phase(page, name).getByText(/^(<1|\d+)%$/).allTextContents()).map((t) => (t === "<1%" ? 0.5 : Number(t.slice(0, -1))))

test("the steps: exposed now first, then by impact; the remediation, and what each remediates", async ({ page }) => {
  await page.goto("/discover/plan?realm=office")
  await expect(page.getByRole("heading", { level: 1, name: "Migration plan" })).toBeVisible()
  const brief = page.getByRole("region", { name: "Plan summary" })
  await expect(brief.getByRole("group", { name: "Plan · Steps" })).toContainText(/15\s*changes for 15 pairs at risk/)
  await expect(brief.getByRole("group", { name: "Plan · Steps" })).toContainText(/4\s*exposed now/)
  await expect(brief.getByRole("group", { name: "Remediation · Server" })).toContainText(/9\s*changes on servers/)
  await expect(brief.getByRole("group", { name: "Remediation · Client" })).toContainText(/6\s*application updates on nodes/)

  // Two phases, in the order they are done.
  await expect(steps(page).getByRole("heading", { level: 3 })).toHaveText([/^Exposed now/, /^Harvest now, decrypt later/])
  await expect(phase(page, /^Exposed now/).getByRole("listitem")).toHaveCount(4)
  // Every change exposed now; of the rest, those of 1% or more of the flows, then the others on request.
  const later = phase(page, /^Harvest now, decrypt later/).getByRole("listitem")
  const before = await later.count()
  expect(before).toBeLessThan(11)
  await page.getByRole("button", { name: "Show all" }).click()
  await expect(later).toHaveCount(11)

  // Within each phase, shares only fall as the list goes on.
  for (const name of [/^Exposed now/, /^Harvest now, decrypt later/]) {
    const s = await shares(page, name)
    expect(s.length).toBeGreaterThan(0)
    expect([...s].sort((a, b) => b - a)).toEqual(s)
  }
  // Each step's running total.
  await expect(step(page, /Update zabbix_agent2 on 2 nodes/)).toContainText(/Running total \d+%/)

  const psql = step(page, /Enable hybrid key exchange on 10\.20\.0\.12:5432/)
  await expect(psql).toContainText("Server")
  await expect(psql).toContainText("psql · TLS 1.3 · PostgreSQL with x25519")

  // Only the client must change, and the registry already negotiates post-quantum with curl.
  const node = step(page, /Update node on 2 nodes/)
  await expect(node).toContainText("Client")
  await expect(node.getByText("Server ready", { exact: true })).toBeVisible()
  await expect(node).toContainText("registry.npmjs.org:443 already negotiates post-quantum with other clients")

  // A pair with no cryptography (apt to pkg.office.example.gov:80) is not at risk: no change names it.
  await expect(step(page, /pkg\.office\.example\.gov:80/)).toHaveCount(0)
})

test("the steps narrow to one side, from the filter or its tile, and the address keeps it", async ({ page }) => {
  await page.goto("/discover/plan?realm=office")
  const filter = steps(page).getByRole("tablist", { name: "Remediation" })
  await expect(filter.getByRole("tab", { name: "All 15" })).toHaveAttribute("aria-selected", "true")
  await filter.getByRole("tab", { name: "Client 6" }).click()
  await expect(page).toHaveURL(/who=client/)
  // The Client tile's toggle says what it does now: back to every step.
  await expect(page.getByRole("region", { name: "Plan summary" }).getByRole("group", { name: "Remediation · Client" }).getByRole("button", { name: "Show all" })).toHaveAttribute("aria-pressed", "true")
  await steps(page).getByRole("button", { name: "Show all" }).click()
  await expect(steps(page).getByRole("listitem")).toHaveCount(6)
  await expect(steps(page).getByRole("heading", { level: 3 })).toHaveText([/^Harvest now, decrypt later/])

  // The Server tile's toggle narrows to the servers, and again shows them all.
  const server = page.getByRole("region", { name: "Plan summary" }).getByRole("group", { name: "Remediation · Server" })
  await server.getByRole("button", { name: /^Show/ }).click()
  await expect(filter.getByRole("tab", { name: "Server 9" })).toHaveAttribute("aria-selected", "true")
  await expect(server.getByRole("button", { name: "Show all" })).toHaveAttribute("aria-pressed", "true")
  await page.reload()
  await expect(filter.getByRole("tab", { name: "Server 9" })).toHaveAttribute("aria-selected", "true")
})

test("a protocol that cannot be upgraded is a step of its own: replace it with VeilNet", async ({ page }) => {
  await page.goto("/discover/plan?realm=field")
  // field's AI agent wrote its analysis (discover-agent.spec.ts): this is the computed plan's.
  await page.getByRole("button", { name: "Show the computed plan" }).click()
  const filter = steps(page).getByRole("tablist", { name: "Remediation" })
  await filter.getByRole("tab", { name: "Replace 1" }).click()
  await expect(page).toHaveURL(/who=replace/)
  const tunnel = step(page, /Replace the WireGuard tunnel to vpn\.partner\.example\.net:51820 with VeilNet/)
  await expect(tunnel).toContainText("wireguard-go · WireGuard with x25519, which cannot be upgraded")
  await expect(steps(page).getByRole("listitem")).toHaveCount(1)
})

test("a step leads to the pairs it fixes", async ({ page }) => {
  await page.goto("/discover/plan?realm=office")
  await page.getByRole("button", { name: "Show all" }).click()
  await step(page, /Enable hybrid key exchange on 10\.20\.0\.12:5432/).getByRole("link", { name: /^View \d+ pairs? of step \d+$/ }).click()
  await expect(page).toHaveURL(/\/discover\/inventory\?realm=office&q=10\.20\.0\.12%3A5432$/)
  await expect(page.getByRole("searchbox", { name: "Search connections" })).toHaveValue("10.20.0.12:5432")
  await expect(page.getByText(/^Showing \d+–\d+ of 1$/)).toBeVisible()
})

test("what the other policy would add, and the plan under it", async ({ page }) => {
  await page.goto("/discover/plan?realm=office")
  const cnsa = page.getByRole("heading", { name: "Under CNSA 2.0" }).locator("xpath=ancestor::*[@data-slot='card'][1]")
  await expect(cnsa).toContainText("+11")
  await expect(cnsa).toContainText("pairs would need a change")
  await expect(cnsa).toContainText("Requires ML-KEM-1024")
  await expect(cnsa).toContainText("Quantum-safe today; Medium under CNSA 2.0.")
  await cnsa.getByRole("button", { name: "Switch to CNSA 2.0" }).click()
  await expect(page).toHaveURL(/policy=cnsa/)
  await openScope(page)
  await expect(page.getByRole("tablist", { name: "Policy" }).getByRole("tab", { name: "CNSA 2.0" })).toHaveAttribute("aria-selected", "true")
  await closeScope(page)
  const nist = page.getByRole("heading", { name: "Under NIST / OMB" }).locator("xpath=ancestor::*[@data-slot='card'][1]")
  await expect(nist).toContainText("−11")
})

test("progress, against the dates it is measured by", async ({ page }) => {
  await page.goto("/discover/plan?realm=office")
  await expect(page.getByRole("heading", { name: "Progress" })).toBeVisible()
  // What changed, each regression placed in the plan.
  await expect(page.getByRole("list", { name: "Changes in 7 days" })).toContainText(/Regressed: now step \d+/)
  // The deployment's profile's dates, as the plan answers them.
  await expect(page.getByText("us-dod profile", { exact: true })).toBeVisible()
  for (const date of ["TLS 1.3 required", "Post-quantum key establishment", "Post-quantum signatures", "Migration complete"])
    await expect(page.getByText(date, { exact: true })).toBeVisible()
  await expect(page.getByText("CNSA 2.0 alone in servers and cloud services", { exact: true })).toHaveCount(0)
  // Under CNSA 2.0, CNSA 2.0's own as well.
  await page.goto("/discover/plan?realm=office&policy=cnsa")
  await expect(page.getByText("CNSA 2.0 alone in servers and cloud services", { exact: true })).toBeVisible()
})

test("every realm's plan, and the realm each change is in", async ({ page }) => {
  await page.goto("/overview")
  await openPage(page, "Discovery", "Migration plan")
  await expect(page).toHaveURL(/\/discover\/plan$/)
  await expectRealm(page, "all")
  // field's AI agent wrote its analysis (discover-agent.spec.ts): the computed plan is a click away.
  await page.getByRole("button", { name: "Show the computed plan" }).click()
  await page.getByRole("button", { name: "Show all" }).click()
  // mail.example.gov:443 must change in office and in field: one change each, each naming its realm.
  await expect(step(page, /Upgrade mail\.example\.gov:443 to TLS 1\.3 with hybrid key exchange/)).toHaveCount(2)
  await expect(step(page, /Upgrade mail\.example\.gov:443 to TLS 1\.3 with hybrid key exchange/).filter({ hasText: "· field" })).toHaveCount(1)
})

test("a user is told it is not theirs", async ({ page }) => {
  await asRole(page, "user")
  await page.goto("/discover/plan")
  await expect(page.getByText("Auditor role required")).toBeVisible()
  await expect(page.getByText("The migration plan is available to the Auditor, Manager and Admin roles.")).toBeVisible()
})
