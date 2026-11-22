import type { Page } from "@playwright/test"

import { call } from "./support/bff"
import { BASE } from "./support/env"
import { evidence, expect, test } from "./support/fixtures"
import { refusedSignIn, signIn } from "./support/keycloak"
import { load, person, save } from "./support/state"

/**
 * An admin changing people while they are signed in. A role change applies at
 * the person's next request without signing them out; disabling, resetting
 * and deleting end their sessions, and Keycloak refuses them until undone.
 * Every change is in the activity record, by the admin who made it.
 */

// Each test builds on the one before: after a failure, the rest are skipped.
test.describe.configure({ mode: "serial" })
const row = (page: Page, username: string) => page.getByRole("row", { name: username, exact: true })

async function act(admin: Page, username: string, item: string) {
  await admin.goto("/manage/people")
  await row(admin, username).getByRole("button", { name: `More for ${username}` }).click()
  await admin.getByRole("menuitem", { name: item }).click()
}

test("a demoted manager's open console loses what the new role cannot do, without signing out", async ({ as }) => {
  const mgr = await as("mgr")
  await mgr.goto("/protect/nodes")
  await expect(mgr.getByRole("button", { name: "Commission node" })).toBeVisible()

  // The role is changed in its cell.
  const admin = await as("sysadmin")
  await admin.goto("/manage/people")
  await row(admin, "mgr").getByRole("button", { name: "Edit mgr’s role" }).click()
  const edit = row(admin, "mgr").getByRole("form", { name: "Edit mgr’s role" })
  await edit.getByLabel("Role for mgr").selectOption("guardian-auditor")
  await evidence(admin, "33-change-role")
  await edit.getByRole("button", { name: "Save" }).click()
  await expect(edit).toHaveCount(0)
  await expect(row(admin, "mgr").getByRole("cell").nth(1)).toHaveText("Auditor")
  save((s) => {
    s.people.mgr.role = "guardian-auditor"
  })

  // The very next write is refused as an auditor's, and the page follows.
  const office = load().realms.office
  expect((await call(mgr, "POST", `/realms/${office}/nodes`, {})).status).toBe(403)
  await expect(mgr.getByRole("button", { name: "Commission node" })).toHaveCount(0, { timeout: 45_000 })
  // The account menu names the new role.
  await expect(mgr.getByRole("button", { name: "Account menu, mgr (Auditor)" })).toBeVisible()
  await evidence(mgr, "34-demoted-manager-same-session")
  // Still signed in.
  expect((await call(mgr, "GET", "/auth/me")).status).toBe(200)
})

test("disabling ends the session at once and refuses sign-in until re-enabled", async ({ as, browser }) => {
  const aud = await as("aud")
  await aud.goto("/overview")

  // Disabling and enabling wait beside the state, and still ask.
  const admin = await as("sysadmin")
  await admin.goto("/manage/people")
  await row(admin, "aud").getByRole("button", { name: "Disable", exact: true }).click()
  await evidence(admin, "35-disable")
  await admin.getByRole("dialog", { name: "Disable aud?" }).getByRole("button", { name: "Disable account" }).click()
  await expect(row(admin, "aud")).toContainText("Disabled")
  // The account says who disabled it and when, from guardian's record of the disable: sysadmin's token's username.
  const listed = async () =>
    ((await call(admin, "GET", "/accounts")).body.accounts as { username: string; disabledAt: string | null; disabledBy: string | null }[]).find(
      (a) => a.username === "aud"
    )!
  const disabled = await listed()
  expect(disabled.disabledBy).toBe("sysadmin")
  expect(Date.parse(disabled.disabledAt ?? "")).toBeGreaterThan(Date.now() - 60 * 60 * 1000)

  expect((await call(aud, "GET", "/realms")).status).toBe(401)
  await expect(aud.getByText("Your session has ended")).toBeVisible({ timeout: 45_000 })
  await evidence(aud, "36-disabled-session-ended")

  const fresh = await (await browser.newContext({ baseURL: BASE, ignoreHTTPSErrors: true })).newPage()
  expect(await refusedSignIn(fresh, "aud", person("aud").password)).toMatch(/disabled/i)
  await evidence(fresh, "37-disabled-sign-in-refused")

  await admin.goto("/manage/people")
  await row(admin, "aud").getByRole("button", { name: "Enable", exact: true }).click()
  await admin.getByRole("dialog", { name: "Enable aud?" }).getByRole("button", { name: "Enable account" }).click()
  await expect(row(admin, "aud")).toContainText("Active")
  expect(await listed()).toMatchObject({ disabledAt: null, disabledBy: null })
  await signIn(fresh, person("aud"))
  await expect(fresh.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible()
  await fresh.context().close()
})

test("a reset signs the person out, and their next sign-in asks for a new password", async ({ as, browser }) => {
  const usr = await as("usr")
  await usr.goto("/overview")

  const admin = await as("sysadmin")
  await act(admin, "usr", "Reset password…")
  await admin.getByRole("dialog", { name: "Reset usr’s password?" }).getByRole("button", { name: "Reset password" }).click()
  const shown = admin.getByRole("dialog", { name: "Temporary password for usr" })
  const temporary = (await shown.getByRole("status", { name: "Temporary password" }).textContent())!.trim()
  await evidence(admin, "38-reset-password")
  await shown.getByRole("button", { name: "Done" }).click()
  expect(temporary).toMatch(/^\S{20}$/)

  expect((await call(usr, "GET", "/realms")).status).toBe(401)

  const before = person("usr").password
  save((s) => {
    s.people.usr.password = temporary
  })
  const fresh = await (await browser.newContext({ baseURL: BASE, ignoreHTTPSErrors: true })).newPage()
  await signIn(fresh, person("usr"), { shots: "39-after-reset" })
  await expect(fresh.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible()
  // The temporary one was spent on choosing another, as Keycloak required.
  expect(person("usr").password === temporary).toBe(false)
  expect(person("usr").password === before).toBe(false)
  await fresh.context().close()
})

test("a deleted account cannot sign in, and every change is on the record", async ({ as, browser }) => {
  const admin = await as("sysadmin")
  await act(admin, "norole", "Delete account…")
  const dialog = admin.getByRole("dialog", { name: "Delete norole?" })
  await dialog.getByLabel("Type norole to confirm").fill("norole")
  await evidence(admin, "40-delete")
  await dialog.getByRole("button", { name: "Delete account" }).click()
  await expect(row(admin, "norole")).toHaveCount(0)

  const fresh = await (await browser.newContext({ baseURL: BASE, ignoreHTTPSErrors: true })).newPage()
  expect(await refusedSignIn(fresh, "norole", person("norole").password)).toMatch(/invalid username or password/i)
  await evidence(fresh, "41-deleted-sign-in-refused")
  await fresh.context().close()

  // Manage's Activity: every change, by whom, how it ended.
  await admin.goto("/manage/activity?record=accounts")
  const record = admin.getByRole("main").getByRole("table")
  for (const change of [
    "Changed the role of Morgan Manager: Manager → Auditor",
    "Disabled Avery Auditor",
    "Enabled Avery Auditor",
    "Reset the password of Uma User",
    "Deleted norole",
  ]) {
    await expect(record.getByRole("row").filter({ hasText: change }).first()).toContainText("Done")
  }
  await evidence(admin, "42-account-activity")
  const events = (await call(admin, "GET", "/accounts/events")).body.items as {
    action: string
    target: string
    actor: string
    outcome: string
    sourceAddr: string | null
  }[]
  expect(events.every((e) => e.actor === "sysadmin" && e.sourceAddr)).toBe(true)
  // Each was written before Keycloak was asked, and settled once it answered.
  expect(events.filter((e) => e.outcome !== "done")).toEqual([])
  await expect(record.getByText(/^(Failed|Not confirmed)$/)).toHaveCount(0)
})
