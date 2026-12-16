import type { Page } from "@playwright/test"

import { CONSENT } from "../e2e/shared"
import { call } from "./support/bff"
import { BASE, firstAdmin, profileSetting } from "./support/env"
import { evidence, expect, openPage, rail, test } from "./support/fixtures"
import { signIn } from "./support/keycloak"
import { load, person, save } from "./support/state"

/**
 * People: every sign-in page shows the profile's system-use notice first; the
 * first admin setup made signs in for the first time, makes
 * everybody else in the console, and each of them signs in for the first time
 * — a one-time code, then a password of their own — into what their role shows.
 */

// Each test builds on the one before: after a failure, the rest are skipped.
test.describe.configure({ mode: "serial" })

// Each role as the console words it: the table, the choice and the record.
const PEOPLE = [
  { username: "mgr", first: "Morgan", last: "Manager", role: "guardian-manager", word: "Manager", said: "as a manager" },
  { username: "aud", first: "Avery", last: "Auditor", role: "guardian-auditor", word: "Auditor", said: "as an auditor" },
  { username: "usr", first: "Uma", last: "User", role: "guardian-user", word: "User", said: "as a user" },
  { username: "norole", first: "Noor", last: "Nobody", role: null, word: "No role", said: "with no role" },
  { username: "admin2", first: "Ada", last: "Second", role: "guardian-admin", word: "Admin", said: "as an admin" },
] as const

const row = (page: Page, username: string) => page.getByRole("row", { name: username, exact: true })

test("every sign-in page shows the profile's notice, and asks for nothing until it is accepted", async ({ browser }) => {
  const title = profileSetting("GUARDIAN_LOGIN_BANNER_TITLE")
  const text = profileSetting("GUARDIAN_LOGIN_BANNER_TEXT")
  expect(title, "the run's profile turns the login banner on").toBeTruthy()
  const context = await browser.newContext({ baseURL: BASE, ignoreHTTPSErrors: true })
  const page = await context.newPage()

  // The console's own page names consenting to it first among what Keycloak asks: setup told it the notice is on.
  await page.goto("/login")
  await expect(page.getByRole("region", { name: "Keycloak then asks for" }).getByRole("listitem")).toHaveText([
    /Consent to the system-use notice$/,
    /Username and password$/,
    /One-time code from your authenticator app$/,
  ])

  // Guardian's realm, as the console's sign-in link reaches it.
  await page.getByRole("link", { name: "Sign in", exact: true }).click()
  await page.waitForURL(/\/auth\/realms\/guardian\//)
  await expect(page.getByRole("region", { name: title })).toContainText(text)
  await expect(page.locator("#username")).toBeHidden()
  await expect(page.locator("#kc-login")).toBeHidden()
  await evidence(page, "00-notice-a-guardian")
  await page.getByRole("checkbox", { name: CONSENT }).check()
  await expect(page.locator("#username")).toBeVisible()
  await evidence(page, "00-notice-b-consented")

  // The master realm, where Keycloak's own administrators sign in.
  await page.goto("/auth/admin/master/console/")
  await page.waitForURL(/\/auth\/realms\/master\//)
  await expect(page.getByRole("region", { name: title })).toContainText(text)
  await expect(page.locator("#username")).toBeHidden()
  await evidence(page, "00-notice-c-master")
  await context.close()
})

test("the first admin signs in for the first time, setting up a code and a password", async ({ as }) => {
  const { username, password } = firstAdmin()
  expect(username).toBe("sysadmin")
  // Recorded once: a rerun against a kept stack signs in as what it became.
  save((s) => {
    s.people[username] ??= { username, password, role: "guardian-admin" }
  })

  const page = await as("sysadmin", { shots: "01-first-sign-in" })
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible()
  await evidence(page, "01-first-sign-in-d-dashboard")
  // The temporary password is spent: the account now has its own, and a code.
  const me = person("sysadmin")
  expect(me.totp).toBeTruthy()
  expect(me.password === password, "the temporary password was spent").toBe(false)
  const who = await call(page, "GET", "/auth/me")
  expect(who.body.roles).toContain("guardian-admin")
})

test("a wrong one-time code is refused, and the right one let through", async ({ browser }) => {
  const context = await browser.newContext({ baseURL: BASE, ignoreHTTPSErrors: true })
  const page = await context.newPage()
  await signIn(page, person("sysadmin"), { wrongCodeFirst: true, shots: "02-sign-in" })
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible()
  // A cookie for as long as the browser runs: the session behind it ends with
  // its refresh token or the console's idle sign-out, never at a Max-Age that
  // was the first refresh token's life.
  const cookie = (await context.cookies()).find((c) => c.name === "guardian_session")
  expect(cookie?.expires, "the session cookie carries no lifetime").toBe(-1)
  expect(cookie?.httpOnly).toBe(true)
  await context.close()
})

test("an admin makes everybody else in the console, each shown a password once", async ({ as }) => {
  const page = await as("sysadmin")
  await openPage(page, "Manage", "People")
  await expect(page.getByRole("heading", { level: 1, name: "People" })).toBeVisible()
  // Only the admin so far, marked as the caller; the service account is not a person.
  await expect(row(page, "sysadmin")).toContainText("you")
  await expect(page.getByRole("row", { name: /service-account/ })).toHaveCount(0)

  const create = page.getByRole("main").getByRole("button", { name: "Create account" })
  await create.click()
  const form = page.getByRole("dialog", { name: "Create account" })
  await form.getByLabel("Username").fill("Not Valid")
  await form.getByRole("button", { name: "Next" }).click()
  await expect(form.getByRole("alert")).toContainText("lowercase letters")
  await page.keyboard.press("Escape")
  await expect(form).toBeHidden()

  for (const p of PEOPLE) {
    await create.click()
    const dialog = page.getByRole("dialog", { name: "Create account" })
    await dialog.getByLabel("Username").fill(p.username)
    await dialog.getByLabel("First name").fill(p.first)
    await dialog.getByLabel("Last name").fill(p.last)
    // Person, then role, then the review that creates it.
    await dialog.getByRole("button", { name: "Next" }).click()
    await dialog.getByRole("radio", { name: new RegExp(`^${p.word}`) }).check()
    if (p.username === "mgr") await evidence(page, "03-create-account")
    await dialog.getByRole("button", { name: "Next" }).click()
    await dialog.getByRole("button", { name: "Create account" }).click()

    const shown = page.getByRole("dialog", { name: `Temporary password for ${p.username}` })
    const output = shown.getByRole("status", { name: "Temporary password" })
    await expect(output).toHaveText(/^\S{20}$/)
    if (p.username === "mgr") await evidence(page, "04-temporary-password")
    const temporary = (await output.textContent())!.trim()
    save((s) => {
      s.people[p.username] = { username: p.username, password: temporary, role: p.role }
    })
    await shown.getByRole("button", { name: "Done" }).click()
    await expect(shown).toBeHidden()

    await expect(row(page, p.username)).toContainText("Pending setup")
    await expect(row(page, p.username)).toContainText(p.word)
  }
  await evidence(page, "05-accounts-created")

  // Recorded, by the admin who did it, on Manage's Activity.
  await openPage(page, "Manage", "Activity")
  const record = page.getByRole("main").getByRole("table")
  for (const p of PEOPLE) {
    await expect(record.getByRole("row").filter({ hasText: `Created ${p.first} ${p.last} ${p.said}` })).toContainText("Done")
  }
  await evidence(page, "05-accounts-created-record")
  const ids = await call(page, "GET", "/accounts")
  save((s) => {
    for (const a of ids.body.accounts) if (s.people[a.username]) s.people[a.username].id = a.id
  })
})

test("the API holds every account to its rules", async ({ as }) => {
  const page = await as("sysadmin")
  const me = person("sysadmin")
  const base = { firstName: "A", lastName: "B" }

  expect((await call(page, "POST", "/accounts", { ...base, username: "mgr", role: "guardian-user" })).status, "a taken name").toBe(409)
  expect((await call(page, "POST", "/accounts", { ...base, username: "x1", role: "realm-admin" })).status, "a role guardian does not grant").toBe(400)
  expect((await call(page, "POST", "/accounts", { ...base, username: "service-account-x", role: null })).status, "Keycloak's own prefix").toBe(400)
  expect((await call(page, "POST", "/accounts", { ...base, username: "x2", role: null, groups: ["admins"] })).status, "an unknown field").toBe(400)

  const self = load().people.sysadmin.id!
  expect(me.username).toBe("sysadmin")
  for (const [method, path, body] of [
    ["PATCH", `/accounts/${self}`, { role: "guardian-user" }],
    ["PATCH", `/accounts/${self}`, { enabled: false }],
    ["POST", `/accounts/${self}/password`, undefined],
    ["DELETE", `/accounts/${self}`, undefined],
  ] as const) {
    const r = await call(page, method, path, body)
    expect(r.status, `${method} own account`).toBe(409)
    expect(r.body.message).toContain("your own account")
  }
})

test("everybody signs in for the first time, into what their role shows", async ({ as }) => {
  for (const p of PEOPLE) {
    const page = await as(p.username)
    expect(person(p.username).totp, `${p.username} enrolled a code`).toBeTruthy()
    if (p.role === null) {
      await expect(page.getByRole("heading", { name: "No role assigned to norole" })).toBeVisible()
      await evidence(page, "06-no-role")
      continue
    }
    await expect(
      page.getByRole("heading", { level: 1, name: p.role === "guardian-auditor" ? "Audit" : "Overview" })
    ).toBeVisible()
    // The account menu names the person as the session does, and the role as a word: "mgr (Manager)".
    await expect(page.getByRole("button", { name: `Account menu, ${p.username} (${p.word})` })).toBeVisible()
  }

  // And the page says so: nobody has setup to finish any more.
  const admin = await as("sysadmin")
  await admin.goto("/manage/people")
  for (const p of PEOPLE) await expect(row(admin, p.username)).not.toContainText("Pending setup")
})

test("an auditor reads the accounts and changes none; a user does not see them", async ({ as }) => {
  const aud = await as("aud")
  await openPage(aud, "Manage", "People")
  await expect(row(aud, "mgr")).toBeVisible()
  await expect(aud.getByRole("button", { name: "Create account" })).toHaveCount(0)
  await expect(aud.getByRole("button", { name: /^Change / })).toHaveCount(0)
  await expect(aud.getByRole("main").getByRole("button", { name: /^(Edit|More for|Disable|Enable|Unlock)/ })).toHaveCount(0)
  // A person's page too: read, and nothing to change.
  await row(aud, "mgr").getByRole("link", { name: "Morgan Manager" }).click()
  await expect(aud.getByRole("heading", { level: 1, name: "Morgan Manager" })).toBeVisible()
  await expect(aud.getByRole("region", { name: "Profile", exact: true })).toContainText("Manager")
  await expect(aud.getByRole("button", { name: /^(Edit|Disable|Reset|Sign out|Delete)/ })).toHaveCount(0)
  await evidence(aud, "07-accounts-auditor-read-only")
  expect((await call(aud, "POST", "/accounts", { username: "x3", firstName: "A", lastName: "B", role: null })).status).toBe(403)
  expect((await call(aud, "GET", "/accounts/events")).status).toBe(200)

  // A manager's People are the users who own a node in a realm they operate:
  // none yet, and never an auditor or an admin. They make users, never accounts.
  const mgr = await as("mgr")
  await mgr.goto("/manage/people")
  await expect(mgr.getByRole("button", { name: "Create user" })).toBeVisible()
  await expect(row(mgr, "aud")).toHaveCount(0)
  await expect(row(mgr, "sysadmin")).toHaveCount(0)
  await expect(mgr.getByRole("button", { name: "Create account" })).toHaveCount(0)

  const usr = await as("usr")
  // Manage is an auditor's product: a user's rail leaves it out.
  await expect(rail(usr).getByRole("link", { name: "Protect", exact: true })).toBeVisible()
  await expect(rail(usr).getByRole("link", { name: "Manage", exact: true })).toHaveCount(0)
  await usr.goto("/manage/people")
  await expect(usr.getByText(/Auditor or Manager role required|Auditor role required/)).toBeVisible()
  await evidence(usr, "08-accounts-user-locked")
  expect((await call(usr, "GET", "/accounts")).status).toBe(403)
})
