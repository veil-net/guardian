import type { Locator, Page } from "@playwright/test"

import { accountMenu, asRole, dialog, expect, expectRefusal, isMobile, nodeSheet, test, toast } from "./fixtures"

/**
 * One person's page: their state and last sign-in at the top, what needs
 * someone about them, their profile and sign-in with every change an admin may
 * make in place, the account's actions as its column's last section; the nodes
 * they own and those they commissioned, a manager handing one on from here; the
 * certificates they issued; and their recent sign-ins and what was done by
 * them or to their account.
 */
const RHEA = "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0001"
const HALE = "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0002"
const IBARRA = "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0003"
const BREAK_GLASS = "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0006"

const region = (page: Page, name: string) => page.getByRole("region", { name, exact: true })
/** A line of the person's record: the table's row on a wide screen, the list's item on a phone. */
const line = (page: Page, text: string) =>
  region(page, "Activity").locator("tbody tr, ol > li").filter({ visible: true }).filter({ hasText: text })
/**
 * What opens a node or a certificate in its region (Nodes, Certificates): its
 * name in a row, or its whole row on a phone. Needs attention names some of
 * them too, by what is wrong with them.
 */
const opener = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name: new RegExp(`^Open ${name.replaceAll(".", "\\.")}(?![\\w.-])`) })

test("a person's account, their nodes, their certificates and what they did", async ({ page }) => {
  await page.goto(`/manage/people/${HALE}`)
  await expect(page.getByRole("heading", { level: 1, name: "Morgan Hale" })).toBeVisible()
  await expect(page.getByRole("navigation", { name: "breadcrumb" })).toContainText("People")
  await expect(page.getByRole("main").getByText("m.hale · m.hale@agency.gov")).toBeVisible()
  // Their state and last sign-in, at the top.
  await expect(page.getByRole("main").getByText(/^Last sign-in 2 Nov 14:10 UTC$/)).toBeVisible()

  // What needs someone about them: a certificate expired, one expiring, a node exporting nothing.
  const attention = region(page, "Needs attention")
  await expect(attention.getByRole("heading", { level: 3 })).toHaveText([/^Critical\s*1$/, /^Medium\s*1$/, /^Low\s*1$/])
  await expect(attention).toContainText("bench-1.lab.example.gov: certificate expired 3 days ago")
  await expect(attention).toContainText("git.office.example.gov: certificate expires in 9 days")
  await expect(attention).toContainText("bench-3: commissioned without telemetry export")

  const profile = region(page, "Profile")
  await expect(profile).toContainText("Manager")
  await expect(profile).toContainText("Operates all realms or allocated sub-realms, commissions nodes and assigns owners.")
  await expect(profile).toContainText("Local (Keycloak)")
  await profile.getByRole("button", { name: "About the Manager role" }).click()
  await expect(
    page.getByText("Admin includes Manager and Auditor; Manager includes User; Auditor is read-only for auditing and compliance.")
  ).toBeVisible()

  const signIn = region(page, "Sign-in")
  await expect(signIn).toContainText("Password and one-time code")
  await expect(signIn).toContainText("2 Nov 14:10 UTC")
  await expect(signIn).toContainText("Not locked out")
  await expect(signIn).toContainText(/Refused sign-ins\s*None in their record/)

  // The nodes they own, and those they commissioned: gateway-2 was transferred to them.
  const machines = region(page, "Nodes")
  await expect(machines).toContainText("4 owned · 3 commissioned")
  for (const name of ["bench-1", "bench-2", "bench-3", "gateway-2"]) await expect(opener(machines, name)).toBeVisible()
  await expect(machines.getByRole("link", { name: "Open in Protect" })).toHaveAttribute("href", `/protect/nodes?owner=${HALE}`)
  await opener(machines, "bench-1").click()
  await expect(nodeSheet(page, "bench-1")).toBeVisible()
  await page.keyboard.press("Escape")

  const certificates = region(page, "Certificates")
  await expect(certificates).toContainText("8 issued")
  await opener(certificates, "git.office.example.gov").click()
  await expect(page.locator("[data-slot=sheet-content]")).toContainText("git.office.example.gov")
  await page.keyboard.press("Escape")

  // Their sign-ins as Keycloak keeps them, what they issued, the node they revoked: the newest twelve.
  const activity = region(page, "Activity")
  await expect(line(page, "Signed in").first()).toContainText("2 Nov 14:10")
  await expect(line(page, "Signed in").first()).toContainText("from 10.4.0.12")
  if (!isMobile(page)) await expect(activity.getByRole("columnheader", { name: "When (UTC)" })).toBeVisible()
  await expect(activity).toContainText("Revoked rugged-05")
  await expect(activity).toContainText("Issued git.office.example.gov")
  await expect(activity).toContainText("The newest 12 entries. Activity has the full record.")
})

test("a certificate for a node names it, and opens it @desktop", async ({ page }) => {
  await page.goto(`/manage/people/${HALE}`)
  await region(page, "Certificates").getByRole("button", { name: "Open node ws-ops-01" }).click()
  await expect(nodeSheet(page, "ws-ops-01")).toBeVisible()
})

test("an admin changes the person where each value shows", async ({ page }) => {
  await page.goto(`/manage/people/${IBARRA}`)
  const profile = region(page, "Profile")
  const signIn = region(page, "Sign-in")
  const actions = region(page, "Account actions")

  // Their failed sign-ins locked them out: the lockout, said at the top and as needing attention, and the way in again.
  await expect(region(page, "Activity")).toContainText("Sign-in refused: locked out")
  await expect(page.getByRole("main").getByText("Locked out", { exact: true }).first()).toBeVisible()
  await expect(region(page, "Needs attention")).toContainText("s.ibarra: locked out")
  await expect(region(page, "Needs attention")).toContainText("last refused sign-in 29 Oct 07:42 UTC from 10.4.0.31")
  await expect(signIn).toContainText(/Refused sign-ins\s*3 · last 29 Oct 07:42 UTC from 10.4.0.31/)
  await signIn.getByRole("button", { name: "Unlock" }).click()
  await expect(toast(page, "s.ibarra unlocked. Failed sign-in attempts cleared.")).toBeVisible()
  await expect(signIn).toContainText("Not locked out")
  await expect(region(page, "Needs attention")).toHaveCount(0)

  // The role in place says what the role chosen may do before Save.
  await profile.getByRole("button", { name: "Edit s.ibarra’s role" }).click()
  await profile.getByLabel("Role for s.ibarra").selectOption("guardian-manager")
  await expect(profile.getByRole("form", { name: "Edit s.ibarra’s role" })).toContainText("Operates all realms or allocated sub-realms, commissions nodes and assigns owners.")
  await profile.getByRole("button", { name: "Save" }).click()
  await expect(toast(page, "s.ibarra is now a manager. Takes effect on their next request.")).toBeVisible()
  await expect(profile.getByRole("button", { name: "About the Manager role" })).toBeVisible()

  await actions.getByRole("button", { name: "Sign out everywhere" }).click()
  await expect(toast(page, "All sessions for s.ibarra ended.")).toBeVisible()

  // Disabling waits among the account's actions, says what it does, and asks.
  await expect(actions).toContainText("Ends all sessions and blocks sign-in until enabled. Nothing is deleted.")
  await page.getByRole("button", { name: "Disable", exact: true }).click()
  const disable = dialog(page, "Disable s.ibarra?")
  await expect(disable.getByRole("definition")).toHaveText([
    "Every session of s.ibarra ends, and sign-in is refused.",
    "The account, its role, its password and one-time code, and the nodes it owns.",
    "Enable the account; it signs in again as before.",
  ])
  await disable.getByRole("button", { name: "Disable account" }).click()
  await expect(page.getByRole("button", { name: "Enable", exact: true })).toBeVisible()
  await expect(page.getByRole("main").getByText("Disabled", { exact: true })).toBeVisible()

  // Deleting asks for the name, and leaves for the people.
  await actions.getByRole("button", { name: "Delete account…" }).click()
  const del = dialog(page, "Delete s.ibarra?")
  await del.getByLabel("Type s.ibarra to confirm").fill("s.ibarra")
  await del.getByRole("button", { name: "Delete account" }).click()
  await expect(page).toHaveURL(/\/manage\/people$/)
  await expect(toast(page, "s.ibarra deleted.")).toBeVisible()
})

test("an account that still owns active nodes is not deleted, and says why", async ({ page }) => {
  // The API's 409, which the browser logs as a failed request.
  expectRefusal(page, 409)
  await page.goto(`/manage/people/${HALE}`)
  await region(page, "Account actions").getByRole("button", { name: "Delete account…" }).click()
  const del = dialog(page, "Delete m.hale?")
  await del.getByLabel("Type m.hale to confirm").fill("m.hale")
  await del.getByRole("button", { name: "Delete account" }).click()
  await expect(del).toContainText("m.hale still owns 4 active nodes. Transfer ownership first (Nodes, Owner), then delete the account.")
  await expect(page).toHaveURL(new RegExp(`/manage/people/${HALE}$`))
})

test("a manager hands one of the person's nodes on, from their page @desktop", async ({ page }) => {
  await asRole(page, "manager")
  await page.goto(`/manage/people/${HALE}`)
  const machines = region(page, "Nodes")
  await machines.getByRole("button", { name: "Edit owner of gateway-2" }).click()
  const form = machines.getByRole("form", { name: "Edit owner of gateway-2" })
  await form.getByRole("combobox", { name: "Owner" }).selectOption({ label: "Rhea Okafor · r.okafor" })
  await form.getByRole("button", { name: "Transfer" }).click()
  await expect(toast(page, "Ownership of gateway-2 transferred to Rhea Okafor.")).toBeVisible()
  // Rhea commissioned it, so it leaves their list altogether.
  await expect(machines).toContainText("3 owned · 3 commissioned")
  await expect(opener(machines, "gateway-2")).toHaveCount(0)
  // A manager changes nodes, not people: renews their certificates, but no account action is theirs.
  await expect(region(page, "Profile").getByRole("button", { name: /^(Edit|Reset|Sign out|Delete)/ })).toHaveCount(0)
  await expect(region(page, "Account actions")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Disable", exact: true })).toHaveCount(0)
  await expect(region(page, "Certificates").getByRole("button", { name: "Renew git.office.example.gov" })).toBeVisible()
})

test("an auditor reads a person and changes nothing", async ({ page }) => {
  await asRole(page, "auditor")
  await page.goto(`/manage/people/${IBARRA}`)
  const profile = region(page, "Profile")
  await expect(region(page, "Sign-in")).toContainText("Locked out")
  await expect(profile.getByRole("button", { name: /^(Edit|Unlock|Reset|Sign out|Delete)/ })).toHaveCount(0)
  await expect(page.getByRole("main").getByRole("button", { name: /^(Unlock|Reset|Sign out|Delete)/ })).toHaveCount(0)
  await expect(region(page, "Account actions")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Disable", exact: true })).toHaveCount(0)
  await expect(region(page, "Nodes").getByRole("button", { name: /^Edit owner/ })).toHaveCount(0)
})

test("one's own page and a protected one offer no change to the account", async ({ page }) => {
  await page.goto(`/manage/people/${RHEA}`)
  await expect(page.getByRole("heading", { level: 1, name: "Rhea Okafor" })).toBeVisible()
  await expect(region(page, "Profile").getByRole("button", { name: /^(Edit|Unlock|Reset|Sign out|Delete)/ })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^(Disable|Enable)$/ })).toHaveCount(0)
  await expect(region(page, "Account actions")).toHaveCount(0)
  await expect(region(page, "Nodes")).toContainText("13 owned · 14 commissioned")

  await page.goto("/manage/people/0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0006")
  await expect(region(page, "Profile")).toContainText("Keycloak only")
  await expect(region(page, "Profile").getByRole("button", { name: /^(Edit|Reset|Delete)/ })).toHaveCount(0)
})

test("the account menu leads to one's own page, and the palette to anyone's", async ({ page }) => {
  await page.goto("/overview")
  await (await accountMenu(page)).getByRole("menuitem", { name: "Your profile" }).click()
  await expect(page).toHaveURL(new RegExp(`/manage/people/${RHEA}$`))
  await expect(page.getByRole("heading", { level: 1, name: "Rhea Okafor" })).toBeVisible()

  await page.keyboard.press("Control+k")
  const palette = dialog(page, "Search or jump to")
  await palette.getByRole("combobox").fill("ibarra")
  await palette.getByRole("option", { name: /Sol Ibarra/ }).click()
  await expect(page).toHaveURL(new RegExp(`/manage/people/${IBARRA}$`))
})

test("the account menu leads to one's own page without reading the people, on a page that shows none", async ({ page }) => {
  // `GET /accounts` costs the API a Keycloak read per person: only a page that shows people asks it.
  const asked: string[] = []
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/api/guardian/accounts") asked.push(r.url())
  })
  await page.goto("/protect/realms")
  await expect(page.getByRole("heading", { level: 1, name: "Realms", exact: true })).toBeVisible()
  const yours = (await accountMenu(page)).getByRole("menuitem", { name: "Your profile" })
  await expect(yours).toHaveAttribute("href", `/manage/people/${RHEA}`)
  expect(asked).toEqual([])
  // Her page shows people, and reads them.
  await yours.click()
  await expect(page.getByRole("heading", { level: 1, name: "Rhea Okafor" })).toBeVisible()
  expect(asked.length).toBeGreaterThan(0)
})

test("a user has no page of people, and no menu item to one", async ({ page }) => {
  await asRole(page, "user")
  await page.goto(`/manage/people/${HALE}`)
  await expect(page.getByText("Auditor or Manager role required")).toBeVisible()
  await expect((await accountMenu(page)).getByRole("menuitem", { name: "Your profile" })).toHaveCount(0)
})

test("an id no account has says so, and leads back", async ({ page }) => {
  await page.goto("/manage/people/no-such-person")
  await expect(page.getByRole("heading", { level: 1, name: "Person not found" })).toBeVisible()
  await page.getByRole("link", { name: "All people" }).click()
  await expect(page).toHaveURL(/\/manage\/people$/)
})

test("their record is read a page at a time, and says it is whole only once it is", async ({ page }) => {
  // The account record's newest two hundred are someone else's, newer than
  // anything of theirs; the page after holds an action on their account.
  const other = (i: number) => ({
    id: `long-${i}`,
    at: new Date(Date.UTC(2026, 10, 3, 12) - i * 60_000).toISOString(),
    actor: "r.okafor",
    action: "password-reset",
    target: "t.nguyen",
    outcome: "done",
    details: {},
    sourceAddr: "10.4.0.12",
  })
  const theirs = { ...other(0), id: "long-theirs", at: "2026-09-01T09:00:00.000Z", action: "signed-out", target: "kc-break-glass" }
  await page.route(
    (url) => url.pathname === "/api/guardian/accounts/events",
    (route) =>
      route.fulfill({
        json:
          new URL(route.request().url()).searchParams.get("cursor") === "older"
            ? { items: [theirs], next: null }
            : { items: Array.from({ length: 200 }, (_, i) => other(i)), next: "older" },
      })
  )
  await page.goto(`/manage/people/${BREAK_GLASS}`)
  const activity = region(page, "Activity")
  // Their Keycloak change of 4 Oct is older than the account record read so
  // far: not shown yet, and nothing said to be all there is.
  await expect(activity.getByText("Older entries are available.")).toBeVisible()
  await expect(activity).not.toContainText("Every entry recorded for this account.")
  await expect(activity).not.toContainText("No activity recorded.")

  await activity.getByRole("button", { name: "Load older" }).click()
  await expect(line(page, "Signed out")).toBeVisible()
  await expect(activity).toContainText("Every entry recorded for this account.")
  await expect(activity.getByRole("button", { name: "Load older" })).toHaveCount(0)
})

test("a log that could not be read says so, and the rest is not called the whole record", async ({ page }) => {
  expectRefusal(page, 503)
  let refused = true
  await page.route(
    (url) => url.pathname === "/api/guardian/audit/keycloak-changes",
    (route) => (refused ? route.fulfill({ status: 503, json: { message: "Keycloak is unreachable." } }) : route.fallback())
  )
  await page.goto(`/manage/people/${BREAK_GLASS}`)
  const activity = region(page, "Activity")
  await expect(activity.getByRole("alert")).toContainText("Activity could not be loaded")
  await expect(activity.getByRole("alert")).toContainText("Keycloak is unreachable.")
  await expect(activity).not.toContainText("No activity recorded.")
  await expect(activity).not.toContainText("Every entry recorded for this account.")

  // Retry asks every log again, and the record shows once each is read.
  refused = false
  await activity.getByRole("button", { name: "Retry" }).click()
  await expect(activity.getByRole("alert")).toHaveCount(0)
  await expect(activity.getByText(/^(Every entry recorded for this account\.|The newest 12 entries\. .*|No activity recorded\.)$/)).toBeVisible()
})

test("a long list of nodes pages, with its search", async ({ page }) => {
  await page.goto(`/manage/people/${RHEA}`)
  const machines = region(page, "Nodes")
  await expect(machines.getByText(/^Showing 1–10 of 14$/)).toBeVisible()
  await machines.getByRole("searchbox", { name: "Search nodes" }).fill("rugged")
  await expect(machines.getByText(/^Showing 1–4 of 4$/)).toBeVisible()
  if (!isMobile(page)) await expect(machines.locator("tbody tr")).toHaveCount(4)
})
