import type { Page } from "@playwright/test"

import { asRole, dialog, expect, expectRefusal, holdAnswers, isMobile, sidebar, tabBar, test, toast } from "./fixtures"

/**
 * The auditor workspace over the fixture deployment: SOC 2's audit, open, with
 * one outside auditor admitted (Eve Marsh, e.marsh) and one removed, its
 * requests accepted, answered and open; ISO 27001's, with nobody admitted. An
 * admin opens audits, admits and removes their auditors and closes them;
 * admins answer, pointing at evidence; the audit's own auditors raise
 * requests and accept or reject the answers, each request's activity a thread.
 * An outside auditor's console is its audits alone.
 */
const C001 = "5f1c0a2e-0000-4000-8000-00000000c001"
const C002 = "5f1c0a2e-0000-4000-8000-00000000c002"
const SOC2 = "SOC 2 Type II · FY2026"

const request = (page: Page, title: string) => page.getByRole("list", { name: "Requests" }).getByRole("listitem").filter({ has: page.getByRole("heading", { name: title }) })

test("the audits, open first, each leading to its page", async ({ page }) => {
  await page.goto("/audit/audits")
  await expect(page.getByRole("heading", { level: 1, name: "Audits" })).toBeVisible()
  const audits = isMobile(page) ? page.getByRole("list", { name: "Audits" }).getByRole("link") : page.locator("main tbody tr")
  await expect(audits).toHaveText([/ISO 27001 surveillance 2026/, /SOC 2 Type II · FY2026/])
  await expect(audits.first()).toContainText("1 Jan 2026 to 31 Dec 2026")
  await expect(audits.last()).toContainText("1 Jul 2025 to 30 Jun 2026")
  // Who works in each and what its requests wait on.
  await expect(audits.first()).toContainText("None admitted")
  await expect(audits.first()).toContainText("None raised")
  await expect(audits.last()).toContainText("e.marsh")
  await expect(audits.last()).toContainText("1 open")
  if (!isMobile(page)) {
    await expect(audits.last()).toContainText("1 admitted · 1 removed")
    await expect(audits.last()).toContainText("3 raised · 1 answered · 1 accepted")
    // Filtered by status and framework, each with its count.
    const filter = page.getByRole("tablist", { name: "Filter audits" })
    await expect(filter.getByRole("tab", { name: "Open 2" })).toBeVisible()
    await filter.getByRole("tab", { name: "Closed 0" }).click()
    await expect(page.getByText("No audit matches. Closed audits stay listed here, read-only, with their requests and members.")).toBeVisible()
    await page.getByRole("button", { name: "Clear filters" }).click()
    await page.getByRole("combobox", { name: "Framework" }).selectOption({ label: "SOC 2" })
    await expect(audits).toHaveCount(1)
    await page.getByRole("searchbox", { name: "Search audits" }).fill("e.marsh")
    await expect(audits).toHaveText([/SOC 2 Type II · FY2026/])
  }
  await page.getByRole("link", { name: isMobile(page) ? `Open ${SOC2}` : SOC2 }).click()
  await expect(page).toHaveURL(new RegExp(`/audit/audits/${C001}$`))
  await expect(page.getByRole("heading", { level: 1, name: SOC2, exact: true })).toBeVisible()
  await expect(page.getByText("SOC 2 · 1 Jul 2025 to 30 Jun 2026 · created by r.okafor, 20 Oct 2026", { exact: true })).toBeVisible()
  await expect(page.getByRole("link", { name: "Download evidence pack for SOC 2, 1 Jul 2025 to 30 Jun 2026" })).toHaveAttribute(
    "href",
    `/api/guardian/audit/audits/${C001}/packs/new`
  )
  if (!isMobile(page)) {
    const crumbs = page.getByRole("navigation", { name: "breadcrumb" })
    await expect(crumbs.getByRole("link", { name: "Audits" })).toHaveAttribute("href", "/audit/audits")
    await expect(crumbs).toContainText(SOC2)
  }
})

test("an admin opens an audit in steps; none is admitted without an outside auditor's account", async ({ page }) => {
  await page.goto("/audit/audits")
  await page.getByRole("button", { name: "Create audit" }).click()
  const form = dialog(page, "Create audit")
  await form.getByRole("button", { name: "Next" }).click()
  await expect(form.getByText("Enter a name for the audit.")).toBeVisible()
  await expect(form.getByLabel("Name")).toHaveAttribute("aria-invalid", "true")
  await form.getByLabel("Name").fill("CPS 234 review 2026")
  await form.getByRole("checkbox", { name: "CPS 234" }).click()
  await form.getByRole("button", { name: "Next" }).click()
  await form.getByRole("button", { name: "Next" }).click()
  await expect(form.getByText("Enter the start and end dates of the audit period.")).toBeVisible()
  await expect(form.getByLabel("From")).toHaveAttribute("aria-invalid", "true")
  await form.getByLabel("From").fill("2026-01-01")
  await form.getByLabel("To", { exact: true }).fill("2026-12-31")
  await form.getByRole("button", { name: "Next" }).click()
  await expect(form.getByRole("definition")).toHaveText([/^CPS 234 review 2026\s*Change$/, /^CPS 234\s*Change$/, /^1 Jan 2026 to 31 Dec 2026\s*Change$/])
  await form.getByRole("button", { name: "Create audit" }).click()
  await expect(toast(page, "CPS 234 review 2026 created. Admit external auditors from the audit page.")).toBeVisible()
  await expect(page).toHaveURL(/\/audit\/audits\/[0-9a-f-]{36}$/)
  await expect(page.getByRole("heading", { level: 1, name: "CPS 234 review 2026" })).toBeVisible()
  await expect(page.getByText("No external auditors admitted.")).toBeVisible()
  // Its evidence is what CPS 234 calls on, and nothing it does not.
  const evidence = page.getByRole("list", { name: "Audit evidence" })
  await expect(evidence.getByRole("listitem")).toHaveCount(14)
  await expect(evidence).toContainText("Node inventory")
  await expect(evidence).not.toContainText("Identity provider changes")
  const admit = page.getByRole("button", { name: "Admit" })
  await expect(admit).toBeDisabled()
  // Why, beside it, before anyone tries.
  await expect(page.getByText("No enabled account holds the guardian-external-auditor role. Grant it in Keycloak first.")).toBeVisible()
  await admit.locator("xpath=..").hover()
  await expect(page.locator("[data-slot=tooltip-content]")).toContainText("No enabled account holds the guardian-external-auditor role. Grant it in Keycloak first.")
})

test("an audit opened after its dialog was closed leaves the admin where they are", async ({ page }) => {
  const release = await holdAnswers(page, "**/api/guardian/audit/audits", "POST")
  await page.goto("/audit/audits")
  await page.getByRole("button", { name: "Create audit" }).click()
  const form = dialog(page, "Create audit")
  await form.getByLabel("Name").fill("CPS 230 review 2026")
  await form.getByRole("checkbox", { name: "CPS 230" }).click()
  await form.getByRole("button", { name: "Next" }).click()
  await form.getByLabel("From").fill("2026-01-01")
  await form.getByLabel("To", { exact: true }).fill("2026-12-31")
  await form.getByRole("button", { name: "Next" }).click()
  await form.getByRole("button", { name: "Create audit" }).click()
  await expect(form.getByRole("button", { name: "Creating…" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(form).toBeHidden()

  release()
  // Opened, and listed, but nobody is taken to it from a dialog they closed.
  await expect(toast(page, "CPS 230 review 2026 created. Admit external auditors from the audit page.")).toBeVisible()
  await expect(page.locator("main")).toContainText("CPS 230 review 2026")
  await expect(page).toHaveURL(/\/audit\/audits$/)
})

test("an admin removes an outside auditor after a confirm that says what it means; the record keeps them", async ({ page }) => {
  await page.goto(`/audit/audits/${C001}`)
  const members = page.getByRole("list", { name: "Members" })
  await expect(members).toContainText("e.marsh")
  await expect(page.getByRole("list", { name: "Removed" })).toContainText("k.lowe · removed by r.okafor, 24 Oct 2026")
  await members.getByRole("button", { name: "Remove e.marsh" }).click()
  const confirm = dialog(page, `Remove e.marsh from ${SOC2}?`)
  // What it does, in order, before the button that does it.
  await expect(confirm.getByRole("definition")).toHaveText([
    "e.marsh loses access to the audit's requests, evidence and pack.",
    "The audit record keeps their membership, and who removed them and when.",
    "An admin can admit them again.",
  ])
  await confirm.getByRole("button", { name: "Remove from audit" }).click()
  await expect(toast(page, `e.marsh removed from ${SOC2}.`)).toBeVisible()
  await expect(page.getByText("No external auditors admitted.")).toBeVisible()
  await expect(page.getByRole("list", { name: "Removed" }).getByRole("listitem")).toHaveCount(2)
})

test("an admin closes an audit after a confirm that says what it means; from then on it is read, not written", async ({ page, baseURL }) => {
  await page.goto(`/audit/audits/${C001}`)
  await page.getByRole("button", { name: "Close audit" }).click()
  const confirm = dialog(page, `Close ${SOC2}?`)
  await expect(confirm).toContainText("2 requests are still open or awaiting a decision, and will stay so.")
  await expect(confirm.getByRole("definition")).toHaveText([
    "No request can be raised, answered, accepted, rejected or commented on, and no auditor admitted or removed.",
    "Its requests, answers, comments and members stay on record, and its evidence and pack can still be downloaded.",
    "A closed audit cannot be opened again.",
  ])
  await confirm.getByRole("button", { name: "Close audit" }).click()
  await expect(toast(page, `${SOC2} closed. It is read-only from now on.`)).toBeVisible()
  await expect(confirm).toHaveCount(0)
  await expect(page.getByText(/· closed by r\.okafor, \d{1,2} \w{3} \d{4}$/)).toBeVisible()
  // Its writes stay where they were, disabled with the reason; closing is not offered again.
  await expect(page.getByRole("button", { name: "Close audit" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Remove", exact: true })).toBeDisabled()
  await expect(request(page, "Break-glass account").getByRole("button", { name: "Answer", exact: true })).toBeDisabled()
  await expect(page.getByRole("button", { name: /^Comment on/ })).toHaveCount(0)
  await expect(page.getByRole("link", { name: /^Download evidence pack for/ })).toBeVisible()
  // The API refuses what the console no longer offers.
  const again = await page.request.post(`/api/guardian/audit/audits/${C001}/close`, { headers: { origin: new URL(baseURL!).origin } })
  expect(again.status()).toBe(409)
  expect(((await again.json()) as { message: string }).message).toBe("This audit is closed.")

  await page.goto("/audit/audits")
  if (!isMobile(page)) {
    await expect(page.getByRole("tablist", { name: "Filter audits" }).getByRole("tab", { name: "Closed 1" })).toBeVisible()
    await expect(page.locator("main tbody tr").last()).toContainText(/SOC 2 Type II · FY2026.*Closed/)
  } else await expect(page.getByRole("list", { name: "Audits" }).getByRole("link").last()).toContainText(/SOC 2 Type II · FY2026.*Closed/)
})

test("an auditor closes no audit, and a manager has no Audit access", async ({ page }) => {
  await asRole(page, "auditor")
  await page.goto(`/audit/audits/${C001}`)
  await expect(page.getByRole("heading", { level: 1, name: SOC2, exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Close audit" })).toHaveCount(0)

  await asRole(page, "manager")
  await page.goto(`/audit/audits/${C001}`)
  await expect(page.getByText("Auditor role required")).toBeVisible()
})

test("an admin answers a request, pointing at evidence, and comments; an auditor reads", async ({ page }) => {
  await page.goto(`/audit/audits/${C001}`)
  const open = request(page, "Break-glass account")
  await expect(open).toContainText("Open")
  await open.getByRole("button", { name: "Answer", exact: true }).click()
  const answer = open.getByRole("form", { name: "Edit answer to Break-glass account" })
  await answer.getByRole("button", { name: "Send answer" }).click()
  await expect(answer.getByRole("alert")).toHaveText("Enter an answer.")
  await answer.getByRole("textbox", { name: "Answer to Break-glass account" }).fill("Sealed with two holders; every use is in the identity provider changes.")
  await answer.getByRole("checkbox", { name: "Privileged accounts" }).click()
  await answer.getByRole("checkbox", { name: "Identity provider changes" }).click()
  await answer.getByRole("button", { name: "Send answer" }).click()
  await expect(toast(page, "Answer sent for “Break-glass account”. The auditor can accept or reject it.")).toBeVisible()
  await expect(open).toContainText("Answered")
  // The answer joins the request's activity, and the request now waits on its auditors.
  await expect(open.getByRole("list", { name: "Activity on Break-glass account" })).toContainText(
    /Answer\s*by r\.okafor, .* UTC\s*Sealed with two holders/
  )
  await expect(open).toContainText("Awaiting a decision by the audit's external auditors")
  await expect(open.getByRole("link", { name: `Download Privileged accounts for ${SOC2}` })).toHaveAttribute(
    "href",
    `/api/guardian/audit/audits/${C001}/evidence/privileged-accounts`
  )
  await expect(open.getByRole("button", { name: "Answer again" })).toBeVisible()

  await open.getByRole("button", { name: "Comment on Break-glass account" }).click()
  await open.getByRole("textbox", { name: "Comment on Break-glass account" }).fill("The holders' names are in the pack.")
  await open.getByRole("button", { name: "Comment", exact: true }).click()
  await expect(open.getByRole("list", { name: "Activity on Break-glass account" })).toContainText(/Comment\s*by r\.okafor, .* UTC\s*The holders' names are in the pack\./)
  // Accepting and raising requests are the external auditors' alone.
  await expect(page.getByRole("button", { name: /^(Accept|Reject|Raise request)/ })).toHaveCount(0)

  await asRole(page, "auditor")
  await page.reload()
  await expect(request(page, "Encryption in transit")).toBeVisible()
  await expect(page.getByRole("button", { name: /^(Answer|Comment|Remove|Admit|Accept)/ })).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Download evidence pack" })).toHaveAttribute("href", `/api/guardian/audit/audits/${C001}/packs/new`)
})

test("an outside auditor's console is its audits alone, and asks for nothing else", async ({ page }) => {
  await asRole(page, "external-auditor")
  const asked = new Set<string>()
  page.on("request", (r) => {
    const path = new URL(r.url()).pathname
    if (path.startsWith("/api/guardian/")) asked.add(path)
  })
  await page.goto("/overview")
  await expect(page).toHaveURL(/\/audit\/audits$/)
  await expect(page.getByRole("heading", { level: 1, name: "Audits" })).toBeVisible()
  await expect(page.getByText("Audits you are a member of.")).toBeVisible()
  const audits = isMobile(page) ? page.getByRole("list", { name: "Audits" }).getByRole("link") : page.locator("main tbody tr")
  await expect(audits).toHaveCount(1)
  await expect(audits).toContainText(SOC2)
  // Nothing of the console's shell: no rail, no tab bar, no palette, no product.
  await expect(sidebar(page)).toHaveCount(0)
  await expect(tabBar(page)).toHaveCount(0)
  await expect(page.getByRole("button", { name: /Search or jump to/ })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Create audit" })).toHaveCount(0)

  // An audit it is not in, and any other page of the console.
  expectRefusal(page, 404)
  await page.goto(`/audit/audits/${C002}`)
  await expect(page.getByRole("heading", { level: 1, name: "Audit not found" })).toBeVisible()
  await page.goto("/manage/people")
  await expect(page).toHaveURL(/\/audit\/audits$/)

  await page.goto(`/audit/audits/${C001}`)
  const crumbs = page.getByRole("navigation", { name: "breadcrumb" })
  await expect(crumbs.getByRole("link", { name: "Audits" })).toHaveAttribute("href", "/audit/audits")
  await expect(crumbs).toContainText(SOC2)
  expect([...asked].every((p) => p === "/api/guardian/audit/audits" || p.startsWith("/api/guardian/audit/audits/")), [...asked].join(", ")).toBe(true)

  // It raises a request, and accepts an answer; it answers none and admits nobody.
  await page.getByRole("button", { name: "Raise request" }).click()
  const raise = dialog(page, "Raise request")
  await raise.getByLabel("Title").fill("Nodes in the period")
  await raise.getByLabel("Description").fill("Every node commissioned or revoked in the audit period.")
  await raise.getByRole("button", { name: "Raise request" }).click()
  await expect(toast(page, "Request raised. An admin will answer it here.")).toBeVisible()
  await expect(request(page, "Nodes in the period")).toContainText(/Raised by e\.marsh.*Open/)

  // Every item the audit's frameworks call on, by the name the catalogue gives it, not only those an answer cited.
  const evidence = page.getByRole("list", { name: "Audit evidence" })
  await expect(evidence.getByRole("listitem")).toHaveCount(18)
  await expect(evidence.getByRole("link", { name: `Download Node inventory for ${SOC2}` })).toHaveAttribute(
    "href",
    `/api/guardian/audit/audits/${C001}/evidence/machine-inventory`
  )
  await expect(evidence).toContainText(/Node inventory\s*Snapshot · As at download/)
  const answered = request(page, "Encryption in transit")
  await expect(answered.getByRole("link", { name: `Download Encryption-in-transit tests for ${SOC2}` })).toHaveAttribute(
    "href",
    `/api/guardian/audit/audits/${C001}/evidence/tls-probes`
  )
  await answered.getByRole("button", { name: "Accept" }).click()
  await expect(toast(page, "“Encryption in transit” accepted.")).toBeVisible()
  await expect(answered).toContainText("Accepted by e.marsh")
  // An open request has nothing to accept yet.
  await expect(request(page, "Break-glass account").getByRole("button", { name: "Accept" })).toBeDisabled()
  await expect(page.getByRole("button", { name: /^(Answer|Remove|Admit)/ })).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Download evidence pack" })).toBeVisible()

  await page.getByRole("button", { name: "Account menu, Eve Marsh" }).click()
  await expect(page.getByRole("menu")).toContainText("e.marsh · External auditor")
})

test("a user is told the audits are not theirs", async ({ page }) => {
  await asRole(page, "user")
  await page.goto("/audit/audits")
  await expect(page.getByText("Auditor role required")).toBeVisible()
})
