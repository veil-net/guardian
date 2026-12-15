import type { Page } from "@playwright/test"

import { asRole, dialog, expect, holdAnswers, isMobile, test, toast } from "./fixtures"

/**
 * The people who may sign in: listed with their role, their one state (Active,
 * Pending setup, Locked out, Disabled), last sign-in and the nodes they own,
 * created with a temporary password shown once, and changed only
 * within the API's rules — never one's own account, never a protected one,
 * never the last admin. Each row opens the person (person.spec.ts).
 */
const row = (page: Page, username: string) => page.getByRole("row", { name: username, exact: true })

/** The people listed: the table's rows on a wide screen, the list's on a phone. */
const people = (page: Page) => page.locator("main tbody tr, main ul[aria-label=People] > li").filter({ visible: true })

/** One person as listed, whichever the screen shows. */
const listed = (page: Page, username: string) => people(page).filter({ hasText: username })

const JWREN = "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0005"

test("lists every person with their role, state, last sign-in and the nodes they own @desktop", async ({ page }) => {
  await page.goto("/manage/people")
  await expect(page.getByRole("heading", { level: 1, name: "People" })).toBeVisible()
  await expect(people(page)).toHaveCount(6)

  await expect(row(page, "r.okafor")).toContainText("you")
  await expect(row(page, "r.okafor")).toContainText("Admin")
  await expect(row(page, "m.hale")).toContainText("Manager")
  await expect(row(page, "m.hale")).toContainText("2 Nov 2026")
  await expect(row(page, "t.nguyen")).toContainText("Pending setup")
  await expect(row(page, "t.nguyen")).toContainText("None recorded")
  await expect(row(page, "j.wren")).toContainText("Disabled")
  await expect(row(page, "s.ibarra")).toContainText("Locked out")
  await expect(row(page, "kc-break-glass")).toContainText("Keycloak only")
  await row(page, "kc-break-glass").getByRole("button", { name: "Why kc-break-glass is protected" }).click()
  await expect(page.getByText("holds realm-management realm-admin in Keycloak")).toBeVisible()

  // Each one's state in its own column, a lockout among them; the nodes each owns.
  const cells = (username: string) => row(page, username).getByRole("cell")
  await expect(cells("s.ibarra").nth(2)).toContainText("Locked out")
  await expect(cells("t.nguyen").nth(2)).toContainText("Pending setup")
  await expect(cells("j.wren").nth(2)).toContainText("Disabled")
  await expect(cells("m.hale").nth(2)).toContainText("Active")
  await expect(cells("s.ibarra").nth(3)).toHaveText("28 Oct 2026")
  await expect(cells("r.okafor").nth(4)).toHaveText("13")
  await expect(cells("m.hale").nth(4)).toHaveText("4")
  // The certificates each issued are the overview's Ownership and the person's page.
  await expect(page.getByRole("columnheader", { name: "Nodes owned" })).toBeVisible()

  // Nothing to do to one's own account, or to one guardian did not make.
  for (const username of ["r.okafor", "kc-break-glass"])
    await expect(row(page, username).getByRole("button", { name: /^(Edit|More|Disable|Enable|Unlock)/ })).toHaveCount(0)

  // The record is Activity's page now, not this one's.
  await expect(page.getByText("changed the role of", { exact: false })).toHaveCount(0)
})

test("each row opens the person, by its name or anywhere on it @desktop", async ({ page }) => {
  await page.goto("/manage/people")
  await row(page, "m.hale").getByRole("link", { name: "Morgan Hale" }).click()
  await expect(page).toHaveURL(/\/manage\/people\/0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0002$/)
  await expect(page.getByRole("heading", { level: 1, name: "Morgan Hale" })).toBeVisible()

  await page.goBack()
  await row(page, "s.ibarra").getByRole("cell").nth(4).click()
  await expect(page.getByRole("heading", { level: 1, name: "Sol Ibarra" })).toBeVisible()
})

test("a phone lists the people, each opening the person, where every change waits", async ({ page }) => {
  test.skip(!isMobile(page), "a wide screen has the table")
  await page.goto("/manage/people")
  await expect(page.getByRole("table")).toBeHidden()
  await expect(people(page)).toHaveCount(6)
  // Each card: the state, the role and nodes, the last sign-in.
  await expect(listed(page, "s.ibarra")).toContainText("Locked out")
  await expect(listed(page, "s.ibarra")).toContainText(/Last sign-in\s*28 Oct 2026/)
  await expect(listed(page, "t.nguyen")).toContainText("Pending setup")
  await expect(listed(page, "r.okafor")).toContainText("13 nodes")
  await page.getByRole("link", { name: /^Open Jo Wren/ }).click()
  await expect(page.getByRole("heading", { level: 1, name: "Jo Wren" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Enable", exact: true })).toBeVisible()
})

test("creates an account in steps and shows its temporary password once", async ({ page }) => {
  await page.goto("/manage/people")
  await page.getByRole("button", { name: "Create account" }).click()
  const form = dialog(page, "Create account")
  const next = form.getByRole("button", { name: "Next" })

  await form.getByLabel("Username").fill("Not Valid")
  await next.click()
  await expect(form.getByRole("alert")).toContainText("lowercase letters")

  await form.getByLabel("Username").fill("m.hale")
  await form.getByLabel("First name").fill("Morgan")
  await form.getByLabel("Last name").fill("Again")
  await next.click()
  await expect(form.getByRole("alert")).toHaveText("An account named m.hale already exists")

  await form.getByLabel("Username").fill("a.kim")
  await form.getByLabel("First name").fill("Ari")
  await form.getByLabel("Last name").fill("Kim")
  await next.click()
  // The roles by their words, each with what it may do.
  await expect(form.getByRole("radio", { name: /^Manager/ })).toBeVisible()
  await form.getByRole("radio", { name: /^Auditor/ }).check()
  await next.click()
  await expect(form.getByRole("definition").filter({ hasText: "Auditor" })).toBeVisible()
  await form.getByRole("button", { name: "Create account" }).click()

  const shown = dialog(page, "Temporary password for a.kim")
  await expect(shown.getByRole("status", { name: "Temporary password" })).toHaveText(/\S{20}/)
  await expect(shown).toContainText("Shown once.")
  // What the account is now: its role, and setup still to finish.
  await expect(shown).toContainText(/Role\s*Auditor/)
  await expect(shown).toContainText(/State\s*Pending setup/)
  await shown.getByRole("button", { name: "Done" }).click()
  await expect(shown).toBeHidden()

  await expect(listed(page, "a.kim")).toContainText("Auditor")
  await expect(listed(page, "a.kim")).toContainText("Pending setup")

  // On the record, by the admin who did it.
  await page.goto("/manage/activity")
  await expect(page.locator("main tr, main li").filter({ visible: true }).filter({ hasText: "Created Ari Kim as an auditor" })).toContainText(
    "Rhea Okafor"
  )
})

test("a temporary password that lands after its dialog was closed is never shown", async ({ page }) => {
  await page.goto("/manage/people")
  const release = await holdAnswers(page, "**/api/guardian/accounts", "POST")
  await page.getByRole("button", { name: "Create account" }).click()
  const form = dialog(page, "Create account")
  await form.getByLabel("Username").fill("a.kim")
  await form.getByLabel("First name").fill("Ari")
  await form.getByLabel("Last name").fill("Kim")
  await form.getByRole("button", { name: "Next" }).click()
  await form.getByRole("button", { name: "Next" }).click()
  await form.getByRole("button", { name: "Create account" }).click()
  await expect(form.getByRole("button", { name: "Creating…" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(form).toBeHidden()

  // The account is made all the same; the password it came with is dropped unseen.
  release()
  await expect(toast(page, "a.kim created. The temporary password was not shown; reset the password to issue a new one.")).toBeVisible()
  await expect(dialog(page, "Temporary password for a.kim")).toHaveCount(0)
  await expect(listed(page, "a.kim")).toContainText("Pending setup")
})

test("a reset password that lands after its dialog was closed is never shown", async ({ page }) => {
  await page.goto(`/manage/people/${JWREN}`)
  const release = await holdAnswers(page, "**/api/guardian/accounts/*/password", "POST")
  await page.getByRole("button", { name: "Reset password…" }).click()
  const confirm = dialog(page, "Reset j.wren’s password?")
  await confirm.getByRole("button", { name: "Reset password" }).click()
  await expect(confirm.getByRole("button", { name: "Resetting…" })).toBeDisabled()
  await page.keyboard.press("Escape")
  await expect(confirm).toBeHidden()

  release()
  await expect(toast(page, "Password for j.wren reset. The temporary password was not shown; reset again to issue a new one.")).toBeVisible()
  await expect(dialog(page, "Temporary password for j.wren")).toHaveCount(0)
})

test("changes a role, unlocks, disables, resets and deletes, each beside what it changes @desktop", async ({ page }) => {
  await page.goto("/manage/people")
  const act = async (username: string, item: string) => {
    await row(page, username).getByRole("button", { name: `More for ${username}` }).click()
    await page.getByRole("menuitem", { name: item }).click()
  }

  // The role is changed in its cell, by its word; the value saved is Keycloak's role.
  await row(page, "m.hale").getByRole("button", { name: "Edit m.hale’s role" }).click()
  await row(page, "m.hale").getByLabel("Role for m.hale").selectOption("guardian-user")
  await row(page, "m.hale").getByRole("button", { name: "Save" }).click()
  await expect(toast(page, "m.hale is now a user. Takes effect on their next request.")).toBeVisible()
  await expect(row(page, "m.hale").getByRole("cell").nth(1)).toHaveText("User")

  // Unlocking waits beside the lockout, and asks nothing: it takes nothing away.
  await row(page, "s.ibarra").getByRole("button", { name: "Unlock" }).click()
  await expect(toast(page, "s.ibarra unlocked. Failed sign-in attempts cleared.")).toBeVisible()
  await expect(row(page, "s.ibarra")).not.toContainText("Locked out")

  // Disabling waits beside the state, and still asks.
  await row(page, "s.ibarra").getByRole("button", { name: "Disable" }).click()
  await dialog(page, "Disable s.ibarra?").getByRole("button", { name: "Disable account" }).click()
  await expect(row(page, "s.ibarra")).toContainText("Disabled")
  // Clicking it opened the dialog, not the person.
  await expect(page).toHaveURL(/\/manage\/people$/)

  await act("j.wren", "Reset password…")
  await dialog(page, "Reset j.wren’s password?").getByRole("button", { name: "Reset password" }).click()
  await expect(dialog(page, "Temporary password for j.wren")).toContainText("All sessions for this account have ended.")
  await page.getByRole("button", { name: "Done" }).click()

  await act("t.nguyen", "Delete account…")
  const del = dialog(page, "Delete t.nguyen?")
  const confirm = del.getByRole("button", { name: "Delete account" })
  await expect(confirm).toBeDisabled()
  await del.getByLabel("Type t.nguyen to confirm").fill("t.nguyen")
  await confirm.click()
  await expect(row(page, "t.nguyen")).toHaveCount(0)

  // Each is on the record, in its words.
  await page.goto("/manage/activity")
  const record = page.getByRole("main").getByRole("table")
  for (const line of [
    "Changed the role of Morgan Hale: Manager → User",
    "Unlocked Sol Ibarra",
    "Disabled Sol Ibarra",
    "Reset the password of Jo Wren",
    "Deleted t.nguyen (User)",
  ])
    await expect(record.getByRole("row").filter({ hasText: line })).toContainText("Done")
})

test("searches and filters the people, keeps the filter in the address, and says when nothing matches", async ({ page }) => {
  await page.goto("/manage/people")
  await page.getByRole("searchbox", { name: "Search people" }).fill("hale")
  await expect(people(page)).toHaveCount(1)
  await expect(listed(page, "m.hale")).toBeVisible()

  await page.getByRole("searchbox", { name: "Search people" }).fill("")
  await page.getByRole("tablist", { name: "Filter people" }).getByRole("tab", { name: "Disabled 1" }).click()
  await expect(page).toHaveURL(/\/manage\/people\?filter=disabled$/)
  await expect(people(page)).toHaveCount(1)
  await expect(listed(page, "j.wren")).toBeVisible()

  // The roles' select counts each.
  await expect(page.getByLabel("Role", { exact: true }).getByRole("option")).toHaveText([
    "Any role · 6",
    "Admin · 2",
    "Manager · 2",
    "Auditor · 1",
    "User · 1",
    "No role · 0",
  ])
  await page.getByLabel("Role", { exact: true }).selectOption("guardian-admin")
  await expect(page).toHaveURL(/\/manage\/people\?filter=disabled&role=guardian-admin$/)
  await expect(page.getByText("No person matches.")).toBeVisible()
  await page.getByRole("button", { name: "Clear filters" }).click()
  await expect(people(page)).toHaveCount(6)
  await expect(page).toHaveURL(/\/manage\/people$/)
})

test("a link opens the people on a filter and a role", async ({ page }) => {
  await page.goto("/manage/people?filter=pending")
  await expect(page.getByRole("tab", { name: "Pending setup 1" })).toHaveAttribute("aria-selected", "true")
  await expect(people(page)).toHaveCount(1)
  await expect(listed(page, "t.nguyen")).toBeVisible()

  // Locked out is a state of its own, and a filter.
  await page.goto("/manage/people?filter=locked")
  await expect(page.getByRole("tab", { name: "Locked out 1" })).toHaveAttribute("aria-selected", "true")
  await expect(people(page)).toHaveCount(1)
  await expect(listed(page, "s.ibarra")).toBeVisible()

  await page.goto("/manage/people?role=guardian-admin")
  await expect(page.getByLabel("Role", { exact: true })).toHaveValue("guardian-admin")
  await expect(people(page)).toHaveCount(2)
})

test.describe("who sees what", () => {
  test("an auditor reads the people and changes nothing @desktop", async ({ page }) => {
    await asRole(page, "auditor")
    await page.goto("/manage/people")
    await expect(row(page, "s.ibarra")).toContainText("Locked out")
    await expect(page.getByRole("button", { name: "Create account" })).toHaveCount(0)
    await expect(page.getByRole("main").getByRole("button", { name: /^(Edit|More for|Disable|Enable|Unlock)/ })).toHaveCount(0)
  })

  test("a manager sees only the users who own a node in their realms, and makes users, never accounts @desktop", async ({ page }) => {
    await asRole(page, "manager")
    await page.goto("/manage/people")
    await expect(page.getByRole("button", { name: "Create user" })).toBeVisible()
    await expect(row(page, "m.hale")).toHaveCount(0)
    await expect(row(page, "s.ibarra")).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Create account" })).toHaveCount(0)
  })

  test("a user is told the people are not theirs", async ({ page }) => {
    await asRole(page, "user")
    await page.goto("/manage/people")
    await expect(page.getByText("Auditor or Manager role required")).toBeVisible()
  })
})
