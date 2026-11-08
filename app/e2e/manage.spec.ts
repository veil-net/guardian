import type { Page } from "@playwright/test"

import { asRole, dialog, expect, isMobile, productPages, test } from "./fixtures"

/**
 * Manage's overview over the fixture deployment: six people (one pending
 * setup, one disabled, one locked out, one Keycloak administrator guardian
 * leaves alone), 24 certificates under two authorities, and the latest of both
 * records. Every figure leads to the list behind it.
 */
const card = (page: Page, title: string) =>
  page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: title, exact: true }) })

/** A card's rows: its table's on a wide screen, its named list's on a phone. */
const rows = (scope: ReturnType<typeof card>) => scope.locator("tbody tr, ul[aria-label] > li").filter({ visible: true })

test("the strip's figures, each leading to its list", async ({ page }) => {
  await page.goto("/manage")
  await expect(page.getByRole("heading", { level: 1, name: "Manage", exact: true })).toBeVisible()
  const strip = page.getByRole("region", { name: "At a glance" })
  for (const [name, value, note] of [
    ["People", "6", "4 can sign in"],
    ["Pending setup", "1", "To set up TOTP, choose a password"],
    ["Admins", "2", "1 changed in Keycloak only"],
    ["Certificates", "24", "20 live, 2 revoked"],
    ["Expiring in 30 days", "3", "Soonest in 9 days"],
    ["Authorities", "2", "Lists next due 29 Sep 2026"],
  ] as const) {
    const figure = strip.locator("div").filter({ has: page.getByRole("link", { name, exact: true }) })
    await expect(figure).toContainText(value)
    await expect(figure).toContainText(note)
  }

  await strip.getByRole("link", { name: "Pending setup", exact: true }).click()
  await expect(page).toHaveURL(/\/manage\/people\?filter=pending$/)
  await expect(page.getByRole("tab", { name: "Pending setup 1" })).toHaveAttribute("aria-selected", "true")

  await page.goto("/manage")
  await strip.getByRole("link", { name: "Expiring in 30 days", exact: true }).click()
  await expect(page).toHaveURL(/\/manage\/certificates\?status=expiring$/)
  await expect(page.getByText(/^Showing \d+–\d+ of 3$/)).toBeVisible()
})

test("who looks after what: each person's machines, those needing care, and what they issued", async ({ page }) => {
  await page.goto("/manage")
  const who = card(page, "Who looks after what")
  await expect(rows(who)).toHaveCount(6)
  // The most machines first.
  await expect(rows(who).first()).toContainText("Rhea Okafor")
  if (isMobile(page)) {
    await expect(rows(who).filter({ hasText: "Morgan Hale" })).toContainText("Manager · 4 machines · 1 need care · 8 certificates")
    await who.getByRole("link", { name: /^Open Morgan Hale/ }).click()
  } else {
    const hale = rows(who).filter({ hasText: "Morgan Hale" })
    // A meter beside the machines, the share of every machine they answer for.
    await expect(hale.getByRole("cell")).toHaveText([/Morgan Hale\s*Manager/, /4$/, /^1/, "8"])
    await expect(hale.getByRole("progressbar", { name: "Morgan Hale's share of the machines" })).toBeVisible()
    // What needs care leads to their machines in Protect.
    await hale.getByRole("link", { name: /^1 of Morgan Hale's machines need care/ }).click()
    await expect(page).toHaveURL(/\/protect\/machines\?owner=0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0002$/)
    await page.goBack()
    await who.getByRole("link", { name: "Morgan Hale", exact: true }).click()
  }
  await expect(page.getByRole("heading", { level: 1, name: "Morgan Hale" })).toBeVisible()
})

test("the roles held, how people sign in, and who is locked out", async ({ page }) => {
  await page.goto("/manage")
  const roles = card(page, "Roles")
  const bars = roles.getByRole("list", { name: "People by role" })
  await expect(bars.getByRole("listitem")).toHaveText([/^Admin.*2$/, /^Manager.*2$/, /^Auditor.*1$/, /^User.*1$/])
  await expect(roles).toContainText("A password and a one-time code")
  await expect(roles).toContainText("15 min, warned a minute before")
  await expect(roles).toContainText(/Locked out now\s*Sol Ibarra/)
  await bars.getByRole("link", { name: "Admin" }).click()
  await expect(page).toHaveURL(/\/manage\/people\?role=guardian-admin$/)
})

test("certificates to renew: their time left, then what ends soonest or rests on a classical key", async ({ page }) => {
  await page.goto("/manage")
  const renew = card(page, "Certificates to renew")
  await expect(renew.getByRole("img", { name: /^Certificates by time left/ })).toBeVisible()
  await expect(renew).toContainText(/Expired\s*2/)
  await expect(renew).toContainText(/30 days or less\s*3/)
  await expect(renew).toContainText(/Over 30 days\s*17/)
  await expect(rows(renew)).toHaveCount(5)
  await expect(rows(renew).first()).toContainText("staging.office.example.gov")
  await expect(rows(renew).filter({ hasText: "ldap.office.example.gov" })).toContainText("classical")
  await expect(renew.getByRole("link", { name: "1 more" })).toBeVisible()
})

test("a manager renews from the overview; an auditor reads it @desktop", async ({ page }) => {
  await asRole(page, "manager")
  await page.goto("/manage")
  await card(page, "Certificates to renew").getByRole("button", { name: "Renew git.office.example.gov" }).click()
  await expect(dialog(page, "Renew git.office.example.gov?")).toBeVisible()

  await asRole(page, "auditor")
  await page.goto("/manage")
  await expect(card(page, "Certificates to renew").getByRole("button", { name: /^Renew/ })).toHaveCount(0)
})

test("the authorities, and the latest of what people did", async ({ page }) => {
  await page.goto("/manage")
  const authorities = card(page, "Authorities")
  await expect(authorities.getByRole("list", { name: "Authorities" }).getByRole("listitem").first()).toContainText(
    "Northern CommandML-DSA-87 root, ML-DSA-65 issuing · 22 issued"
  )
  await expect(authorities).toContainText("next due 29 Sep 2026")

  const activity = page.getByRole("list", { name: "Latest activity" })
  await expect(activity.getByRole("listitem").first()).toContainText("Created Thi Nguyen as a user")
  // What guardian did itself, a probe say, is Activity's to show.
  await expect(activity).not.toContainText("Probed")
  await card(page, "Activity").getByRole("link", { name: "All activity" }).click()
  await expect(page).toHaveURL(/\/manage\/activity$/)
})

test("its main actions follow the role", async ({ page }) => {
  await page.goto("/manage")
  await expect(page.getByRole("button", { name: "Create account" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Issue certificate" })).toBeVisible()

  await asRole(page, "manager")
  await page.reload()
  await expect(page.getByRole("button", { name: "Issue certificate" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Create account" })).toHaveCount(0)

  await asRole(page, "auditor")
  await page.reload()
  await expect(page.getByRole("button", { name: /^(Issue certificate|Create account)$/ })).toHaveCount(0)
})

test("a phone lists Manage's pages at the top of its overview", async ({ page }) => {
  test.skip(!isMobile(page), "a wide screen has the sidebar")
  await page.goto("/manage")
  await expect(productPages(page, "Manage").getByRole("link")).toHaveText(["People", "Certificates", "Authorities", "Activity"])
})

test("a user is told Manage is not theirs", async ({ page }) => {
  await asRole(page, "user")
  await page.goto("/manage")
  await expect(page.getByText("Manage needs guardian-auditor")).toBeVisible()
})
