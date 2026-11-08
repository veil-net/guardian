import type { Page } from "@playwright/test"

import { asRole, dialog, expect, expectRefusal, holdAnswers, isMobile, test, toast } from "./fixtures"

/**
 * The auditor workspace over the fixture deployment: SOC 2's audit, open, with
 * one outside auditor admitted (Eve Marsh, e.marsh) and one removed, its
 * requests accepted, answered and open; ISO 27001's, with nobody admitted. An
 * admin opens audits and admits and removes their auditors; managers answer,
 * pointing at evidence; the audit's own auditors raise requests and accept or
 * reject the answers. An outside auditor's console is its audits alone.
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
  await page.getByRole("link", { name: isMobile(page) ? `Open ${SOC2}` : SOC2 }).click()
  await expect(page).toHaveURL(new RegExp(`/audit/audits/${C001}$`))
  await expect(page.getByRole("heading", { level: 1, name: SOC2 })).toBeVisible()
  await expect(page.getByText("SOC 2 · 1 Jul 2025 to 30 Jun 2026", { exact: true })).toBeVisible()
  if (!isMobile(page)) {
    const crumbs = page.getByRole("navigation", { name: "breadcrumb" })
    await expect(crumbs.getByRole("link", { name: "Auditors" })).toHaveAttribute("href", "/audit/audits")
    await expect(crumbs).toContainText(SOC2)
  }
})

test("an admin opens an audit in steps; none is admitted without an outside auditor's account", async ({ page }) => {
  await page.goto("/audit/audits")
  await page.getByRole("button", { name: "Open an audit" }).click()
  const form = dialog(page, "Open an audit")
  await form.getByRole("button", { name: "Next" }).click()
  await expect(form.getByText("Give the audit a name.")).toBeVisible()
  await form.getByLabel("Name").fill("CPS 234 review 2026")
  await form.getByRole("checkbox", { name: "CPS 234" }).click()
  await form.getByRole("button", { name: "Next" }).click()
  await form.getByRole("button", { name: "Next" }).click()
  await expect(form.getByText("An audit covers a period: give its first and last days.")).toBeVisible()
  await form.getByLabel("From").fill("2026-01-01")
  await form.getByLabel("To", { exact: true }).fill("2026-12-31")
  await form.getByRole("button", { name: "Next" }).click()
  await expect(form.getByRole("definition")).toHaveText([/^CPS 234 review 2026\s*Edit$/, /^CPS 234\s*Edit$/, /^1 Jan 2026 to 31 Dec 2026\s*Edit$/])
  await form.getByRole("button", { name: "Open audit" }).click()
  await expect(toast(page, "CPS 234 review 2026 is open: admit its auditors from its page.")).toBeVisible()
  await expect(page).toHaveURL(/\/audit\/audits\/[0-9a-f-]{36}$/)
  await expect(page.getByRole("heading", { level: 1, name: "CPS 234 review 2026" })).toBeVisible()
  await expect(page.getByText("Nobody from outside is admitted yet.")).toBeVisible()
  const admit = page.getByRole("button", { name: "Admit" })
  await expect(admit).toBeDisabled()
  await admit.locator("xpath=..").hover()
  await expect(page.locator("[data-slot=tooltip-content]")).toContainText("No enabled account holds guardian-external-auditor: grant it in Keycloak first.")
})

test("an audit opened after its dialog was closed leaves the admin where they are", async ({ page }) => {
  const release = await holdAnswers(page, "**/api/guardian/audit/audits", "POST")
  await page.goto("/audit/audits")
  await page.getByRole("button", { name: "Open an audit" }).click()
  const form = dialog(page, "Open an audit")
  await form.getByLabel("Name").fill("CPS 230 review 2026")
  await form.getByRole("checkbox", { name: "CPS 230" }).click()
  await form.getByRole("button", { name: "Next" }).click()
  await form.getByLabel("From").fill("2026-01-01")
  await form.getByLabel("To", { exact: true }).fill("2026-12-31")
  await form.getByRole("button", { name: "Next" }).click()
  await form.getByRole("button", { name: "Open audit" }).click()
  await expect(form.getByRole("button", { name: "Opening…" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(form).toBeHidden()

  release()
  // Opened, and listed, but nobody is taken to it from a dialog they closed.
  await expect(toast(page, "CPS 230 review 2026 is open: admit its auditors from its page.")).toBeVisible()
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
  await expect(confirm).toContainText("The record keeps that they were a member, and who removed them and when.")
  await confirm.getByRole("button", { name: "Remove from audit" }).click()
  await expect(toast(page, `e.marsh reads nothing of ${SOC2} now.`)).toBeVisible()
  await expect(page.getByText("Nobody from outside is admitted yet.")).toBeVisible()
  await expect(page.getByRole("list", { name: "Removed" }).getByRole("listitem")).toHaveCount(2)
})

test("a manager answers a request, pointing at evidence, and comments; an auditor reads", async ({ page }) => {
  await asRole(page, "manager")
  await page.goto(`/audit/audits/${C001}`)
  const open = request(page, "Break-glass account")
  await expect(open).toContainText("Open")
  await open.getByRole("button", { name: "Answer", exact: true }).click()
  const answer = open.getByRole("form", { name: "Edit answer to Break-glass account" })
  await answer.getByRole("button", { name: "Send answer" }).click()
  await expect(answer.getByRole("alert")).toHaveText("Write the answer.")
  await answer.getByRole("textbox", { name: "Answer to Break-glass account" }).fill("Sealed with two holders; every use is in the identity provider changes.")
  await answer.getByRole("checkbox", { name: "Privileged accounts" }).click()
  await answer.getByRole("checkbox", { name: "Identity provider changes" }).click()
  await answer.getByRole("button", { name: "Send answer" }).click()
  await expect(toast(page, "“Break-glass account” is answered: its auditor accepts or rejects it.")).toBeVisible()
  await expect(open).toContainText("Answered")
  await expect(open.getByRole("link", { name: `Download Privileged accounts for ${SOC2}` })).toHaveAttribute(
    "href",
    `/api/guardian/audit/audits/${C001}/evidence/privileged-accounts`
  )
  await expect(open.getByRole("button", { name: "Answer again" })).toBeVisible()

  await open.getByRole("button", { name: "Comment on Break-glass account" }).click()
  await open.getByRole("textbox", { name: "Comment on Break-glass account" }).fill("The holders' names are in the pack.")
  await open.getByRole("button", { name: "Comment", exact: true }).click()
  await expect(open.getByRole("list", { name: "Comments on Break-glass account" })).toContainText("The holders' names are in the pack.")
  // Admitting and removing are an admin's; accepting, the audit's own auditors'.
  await expect(page.getByRole("button", { name: /^(Remove|Admit|Accept|Reject|Raise a request)/ })).toHaveCount(0)

  await asRole(page, "auditor")
  await page.reload()
  await expect(request(page, "Encryption in transit")).toBeVisible()
  await expect(page.getByRole("button", { name: /^(Answer|Comment|Remove|Admit|Accept)/ })).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Download the audit's pack" })).toHaveAttribute("href", `/api/guardian/audit/audits/${C001}/packs/new`)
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
  await expect(page.getByText("The audits you are a member of.")).toBeVisible()
  const audits = isMobile(page) ? page.getByRole("list", { name: "Audits" }).getByRole("link") : page.locator("main tbody tr")
  await expect(audits).toHaveCount(1)
  await expect(audits).toContainText(SOC2)
  // Nothing of the console's shell: no rail, no tab bar, no palette, no product.
  await expect(page.locator("[data-slot=sidebar-container]")).toHaveCount(0)
  await expect(page.locator("nav[data-slot=tab-bar]")).toHaveCount(0)
  await expect(page.getByRole("button", { name: /Search or jump to/ })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Open an audit" })).toHaveCount(0)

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
  await page.getByRole("button", { name: "Raise a request" }).click()
  const raise = dialog(page, "Raise a request")
  await raise.getByLabel("Title").fill("Machines in the period")
  await raise.getByLabel("What you ask for").fill("Every machine commissioned or revoked in the audit period.")
  await raise.getByRole("button", { name: "Raise request" }).click()
  await expect(toast(page, "Your request is raised: a manager answers it here.")).toBeVisible()
  await expect(request(page, "Machines in the period")).toContainText(/Raised by e\.marsh.*Open/)

  const answered = request(page, "Encryption in transit")
  await expect(answered.getByRole("link", { name: `Download TLS probes for ${SOC2}` })).toHaveAttribute(
    "href",
    `/api/guardian/audit/audits/${C001}/evidence/tls-probes`
  )
  await answered.getByRole("button", { name: "Accept" }).click()
  await expect(toast(page, "“Encryption in transit” is accepted.")).toBeVisible()
  await expect(answered).toContainText("Accepted by e.marsh")
  // An open request has nothing to accept yet.
  await expect(request(page, "Break-glass account").getByRole("button", { name: "Accept" })).toBeDisabled()
  await expect(page.getByRole("button", { name: /^(Answer|Remove|Admit)/ })).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Download the audit's pack" })).toBeVisible()

  await page.getByRole("button", { name: "Eve Marsh: account" }).click()
  await expect(page.getByRole("menu")).toContainText("e.marsh · guardian-external-auditor")
})

test("a user is told the audits are not theirs", async ({ page }) => {
  await asRole(page, "user")
  await page.goto("/audit/audits")
  await expect(page.getByText("Audits need guardian-auditor")).toBeVisible()
})
