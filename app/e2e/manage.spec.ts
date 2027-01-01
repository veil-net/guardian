import type { Page } from "@playwright/test"

import { asRole, dialog, expect, expectRefusal, isMobile, openPage, productPages, test, toast } from "./fixtures"

/**
 * Manage's overview over the fixture deployment: six people (one pending
 * setup, one disabled, one locked out, one Keycloak administrator guardian
 * leaves alone), 24 certificates under two authorities. Its tiles lead to the
 * lists behind them; the accounts and certificates needing someone are listed
 * by severity, each with what deals with it.
 */
const card = (page: Page, title: string) =>
  page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: title, exact: true }) })

/** A card's rows: its table's on a wide screen, its named list's on a phone. */
const rows = (scope: ReturnType<typeof card>) => scope.locator("tbody tr, ul[aria-label] > li").filter({ visible: true })

/** An attention list's items, whichever the screen shows: a line each. */
const items = (page: Page, title: string) => page.getByRole("region", { name: title, exact: true }).getByRole("listitem")

/** A tile of the strip, by its area and label. */
const tile = (page: Page, name: string) => page.getByRole("region", { name: "At a glance" }).getByRole("group", { name })

test("the tiles: people, time left, keys and revocation, each leading to its list", async ({ page }) => {
  await page.goto("/manage")
  await expect(page.getByRole("heading", { level: 1, name: "Manage", exact: true })).toBeVisible()
  for (const [name, figure, context, counts] of [
    ["Accounts · People", "6", "4 can sign in", /1\s*locked out\s*1\s*pending setup\s*1\s*disabled/],
    ["Certificates · Time left", "24", "issued · 20 valid", /2\s*expired\s*3\s*within 30 days\s*2\s*revoked/],
    ["Certificates · Keys", "18", "of 20 valid on ML-DSA keys", /2\s*classical\s*18\s*post-quantum/],
    ["Authorities · Revocation", "2", "authorities · next CRL 29 Sep", /2\s*post-quantum throughout/],
  ] as const) {
    const t = tile(page, name)
    await expect(t).toContainText(figure)
    await expect(t).toContainText(context)
    await expect(t).toContainText(counts)
  }
  // Each bar says its parts in words.
  await expect(tile(page, "Accounts · People").getByRole("img")).toHaveAccessibleName("1 locked out, 1 pending setup, 3 active, 1 disabled")
  await expect(tile(page, "Certificates · Time left").getByRole("img")).toHaveAccessibleName("2 expired, 3 within 30 days, 17 later, 2 revoked")

  await tile(page, "Certificates · Keys").getByRole("link", { name: "Open Certificates on classical keys" }).click()
  await expect(page).toHaveURL(/\/manage\/certificates\?key=classical$/)
  await expect(page.getByText(/^Showing \d+–\d+ of 3$/)).toBeVisible()

  await page.goto("/manage")
  await tile(page, "Accounts · People").getByRole("link", { name: "Open People" }).click()
  await expect(page).toHaveURL(/\/manage\/people$/)
})

test("accounts needing attention: locked out High, pending setup Medium, disabled with a role Low", async ({ page }) => {
  await page.goto("/manage")
  const attention = page.getByRole("region", { name: "Accounts needing attention", exact: true })
  await expect(attention).toContainText("3 accounts")
  await expect(items(page, "Accounts needing attention")).toHaveCount(3)
  await expect(attention.getByRole("heading", { level: 3 })).toHaveText([/^High\s*1$/, /^Medium\s*1$/, /^Low\s*1$/])
  await expect(items(page, "Accounts needing attention").nth(0)).toContainText("Sol Ibarra: locked out")
  await expect(items(page, "Accounts needing attention").nth(1)).toContainText("Thi Nguyen: pending setup")
  await expect(items(page, "Accounts needing attention").nth(1)).toContainText("set up TOTP, choose a password")
  await expect(items(page, "Accounts needing attention").nth(2)).toContainText("Jo Wren: disabled, still holds a role")
  await expect(items(page, "Accounts needing attention").nth(2)).toContainText("Disabled 18 Sep by Rhea Okafor")

  // Each opens the person: the name on a wide screen, the whole row on a phone.
  await attention.getByRole("link", { name: /^Open Thi Nguyen: pending setup/ }).first().click()
  await expect(page.getByRole("heading", { level: 1, name: "Thi Nguyen" })).toBeVisible()
})

test("an account disabled here says by whom and when, and once enabled says neither", async ({ page }) => {
  await page.goto("/manage/people/0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0002")
  await page.getByRole("button", { name: "Disable", exact: true }).click()
  await dialog(page, "Disable m.hale?").getByRole("button", { name: "Disable account" }).click()
  await expect(page.getByRole("button", { name: "Enable", exact: true })).toBeVisible()

  // The answer to the change carries who and when, and the overview says them.
  await openPage(page, "Manage")
  const hale = items(page, "Accounts needing attention").filter({ hasText: "Morgan Hale" })
  await expect(hale).toContainText("Morgan Hale: disabled, still holds a role")
  await expect(hale).toContainText("Disabled 23 Sep by Rhea Okafor")

  await page.goBack()
  await page.getByRole("button", { name: "Enable", exact: true }).click()
  await dialog(page, "Enable m.hale?").getByRole("button", { name: "Enable account" }).click()
  await expect(page.getByRole("button", { name: "Disable", exact: true })).toBeVisible()
  await openPage(page, "Manage")
  await expect(items(page, "Accounts needing attention")).toHaveCount(3)
  await expect(hale).toHaveCount(0)
})

test("an admin unlocks from the overview, and an auditor opens the account @desktop", async ({ page }) => {
  const attention = page.getByRole("region", { name: "Accounts needing attention", exact: true })
  // An auditor reads who is locked out, and opens the account.
  await asRole(page, "auditor")
  await page.goto("/manage")
  await expect(page.getByRole("button", { name: /^Unlock/ })).toHaveCount(0)
  await expect(attention.getByRole("link", { name: "Open account Sol Ibarra" })).toBeVisible()

  await asRole(page, "admin")
  await page.goto("/manage")
  await expect(items(page, "Accounts needing attention").first()).toContainText("Auditor")
  await expect(items(page, "Accounts needing attention").first()).toContainText("28 Oct 2026")
  await attention.getByRole("button", { name: "Unlock s.ibarra" }).click()
  await expect(toast(page, "s.ibarra unlocked. Failed sign-in attempts cleared.")).toBeVisible()
  await expect(attention.getByRole("heading", { level: 3 })).toHaveText([/^Medium\s*1$/, /^Low\s*1$/])
  await expect(tile(page, "Accounts · People")).toContainText("5 can sign in")
})

test("ownership: each person's nodes, those needing attention, and what they issued", async ({ page }) => {
  await page.goto("/manage")
  const who = card(page, "Ownership")
  await expect(who).toContainText("17 nodes · 24 certificates")
  // Those who own or issued anything; the rest named once under them.
  await expect(rows(who)).toHaveCount(2)
  await expect(who).toContainText("Break Glass, Jo Wren, Sol Ibarra and Thi Nguyen own no nodes and have issued no certificates.")
  // The most nodes first.
  await expect(rows(who).first()).toContainText("Rhea Okafor")
  if (isMobile(page)) {
    await expect(rows(who).filter({ hasText: "Morgan Hale" })).toContainText("Manager · 4 nodes · 1 needs attention · 7 certificates")
    await who.getByRole("link", { name: /^Open Morgan Hale/ }).click()
  } else {
    const hale = rows(who).filter({ hasText: "Morgan Hale" })
    await expect(hale.getByRole("cell")).toHaveText([/Morgan Hale\s*Manager\s*1 node needs attention/, "4", "7"])
    await expect(rows(who).filter({ hasText: "Rhea Okafor" }).getByRole("cell")).toHaveText([/Rhea Okafor\s*Admin · you\s*3 nodes need attention/, "13", "17"])
    // What needs attention leads to their nodes in Protect.
    await hale.getByRole("link", { name: "1 node needs attention" }).click()
    await expect(page).toHaveURL(/\/network\/nodes\?owner=0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0002$/)
    await page.goBack()
    await who.getByRole("link", { name: "Morgan Hale", exact: true }).click()
  }
  await expect(page.getByRole("heading", { level: 1, name: "Morgan Hale" })).toBeVisible()
})

test("the roles held, how people sign in, and who is Keycloak's alone", async ({ page }) => {
  await page.goto("/manage")
  const roles = card(page, "Roles")
  const bars = roles.getByRole("list", { name: "People by role" })
  await expect(bars.getByRole("listitem")).toHaveText([/^Admin.*2$/, /^Manager.*2$/, /^Auditor.*1$/, /^User.*1$/])
  await expect(roles).toContainText("Password and one-time code")
  await expect(roles).toContainText("15 min, with a 1 min warning")
  await expect(roles).toContainText(/Keycloak only\s*Break Glass · Admin, kc-break-glass/)
  // Who is locked out is the attention list's to say, with the way in.
  await expect(page.getByRole("region", { name: "Accounts needing attention", exact: true })).toContainText("Sol Ibarra: locked out")
  await bars.getByRole("link", { name: "Admin" }).click()
  await expect(page).toHaveURL(/\/manage\/people\?role=guardian-admin$/)
})

test("certificates to renew: expired, within 30 days, or on a classical key, soonest first", async ({ page }) => {
  await page.goto("/manage")
  const renew = page.getByRole("region", { name: "Certificates to renew", exact: true })
  await expect(renew).toContainText("Expired, within 30 days, or on a classical key")
  await expect(renew.getByRole("heading", { level: 3 })).toHaveText([/^Expired\s*2$/, /^Within 30 days\s*3$/, /^Classical key\s*1$/])
  await expect(items(page, "Certificates to renew")).toHaveCount(6)
  await expect(items(page, "Certificates to renew").first()).toContainText("staging.office.example.gov")
  await expect(items(page, "Certificates to renew").filter({ hasText: "ldap.office.example.gov" })).toContainText("Classical")
  await expect(items(page, "Certificates to renew").last()).toContainText("printer.office.example.gov")
  await expect(renew.getByRole("link", { name: "All certificates" })).toHaveAttribute("href", "/manage/certificates")
  // Each opens its certificate.
  await renew.getByRole("button", { name: /^Open git\.office\.example\.gov/ }).first().click()
  await expect(page.locator("[data-slot=sheet-content]")).toContainText("git.office.example.gov")
})

test("a manager renews from the overview; an auditor reads it @desktop", async ({ page }) => {
  await asRole(page, "manager")
  await page.goto("/manage")
  // A manager runs the certificates they made: git.office is m.hale's.
  await expect(card(page, "Certificates to renew").getByRole("button", { name: "Renew git.office.example.gov" })).toHaveCount(0)
  await card(page, "Certificates to renew").getByRole("button", { name: "Renew nexus.office.example.gov" }).click()
  await expect(dialog(page, "Renew nexus.office.example.gov?")).toBeVisible()

  await asRole(page, "auditor")
  await page.goto("/manage")
  await expect(card(page, "Certificates to renew").getByRole("button", { name: /^Renew/ })).toHaveCount(0)
})

test("the authorities' lists in their tile, and what people did on Activity's page", async ({ page }) => {
  await page.goto("/manage")
  await expect(tile(page, "Authorities · Revocation")).toContainText("next CRL 29 Sep")
  await tile(page, "Authorities · Revocation").getByRole("link", { name: "Open Authorities" }).click()
  await expect(page).toHaveURL(/\/manage\/authorities$/)
  await expect(page.getByRole("region", { name: "Northern Command" })).toContainText("ML-DSA-87")

  // The record is Activity's page, not the overview's.
  await page.goto("/manage")
  await expect(page.getByRole("list", { name: "Latest activity" })).toHaveCount(0)
  await openPage(page, "Manage", "Activity")
  await expect(page).toHaveURL(/\/manage\/activity$/)
  const lines = page.locator("main tbody tr, main ol[aria-label=Activity] > li").filter({ visible: true })
  await expect(lines.first()).toContainText("Created Thi Nguyen as a user")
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
  await expect(productPages(page, "Manage").getByRole("link")).toHaveText([
    "People",
    "Service accounts",
    "Certificates",
    "Authorities",
    "Integrations",
    "Activity",
  ])
})

test("a user is told Manage is not theirs", async ({ page }) => {
  await asRole(page, "user")
  await page.goto("/manage")
  await expect(page.getByText("Auditor or Manager role required")).toBeVisible()
})

test("Identity provider & integrations card shows live counts and calm disabled state", async ({ page }) => {
  await page.goto("/manage")
  const idpCard = card(page, "Identity provider & integrations")
  await expect(idpCard).toBeVisible()
  await expect(idpCard).toContainText(/Connectors\s*1/)
  await expect(idpCard).toContainText(/Identity links\s*1/)
  await expect(idpCard).toContainText(/Active mappings\s*2/)

  await page.route(/\/api\/guardian\/idp\/status$/, async (route) => {
    await route.fulfill({
      status: 200,
      json: { enabled: false, connectorCount: 0, activeLinks: 0, activeMappings: 0 },
    })
  })
  await page.reload()
  await expect(idpCard).toContainText(
    "IdP connectors disabled (set GUARDIAN_IDP_CONNECTORS=on or Helm overlay.idpConnectors=true)",
  )
  await expect(idpCard.getByRole("alert")).toHaveCount(0)
})

test("Identity provider & integrations card shows HTTP 503 with Retry and stays hidden for manager", async ({ page }) => {
  expectRefusal(page, 503)
  let fail = true
  await page.route(/\/api\/guardian\/idp\/status$/, async (route) => {
    if (fail) {
      fail = false
      await route.fulfill({ status: 503, json: { statusCode: 503, message: "IdP backend offline" } })
      return
    }
    await route.continue()
  })
  await page.goto("/manage")
  const idpCard = card(page, "Identity provider & integrations")
  await expect(idpCard.getByRole("alert")).toContainText("HTTP 503")
  await idpCard.getByRole("button", { name: "Retry" }).click()
  await expect(idpCard).toContainText(/Connectors\s*1/)

  const idpCalls: string[] = []
  page.on("request", (req) => {
    if (new URL(req.url()).pathname.startsWith("/api/guardian/idp/")) idpCalls.push(req.url())
  })
  await asRole(page, "manager")
  await page.goto("/manage")
  await expect(page.getByRole("heading", { level: 1, name: "Manage" })).toBeVisible()
  await expect(page.getByText("Identity provider & integrations")).toHaveCount(0)
  expect(idpCalls).toEqual([])
})

test("Identity provider & integrations card hides Configure IdP for read-only auditor", async ({ page }) => {
  await asRole(page, "auditor")
  await page.goto("/manage")
  const idpCard = card(page, "Identity provider & integrations")
  await expect(idpCard).toBeVisible()
  await expect(idpCard.getByRole("link", { name: "Open Integrations" })).toBeVisible()
  await expect(idpCard.getByRole("link", { name: "Configure IdP" })).toHaveCount(0)
})
