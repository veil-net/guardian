import { dialog, expect, holdAnswers, tableRows, test, toast } from "./fixtures"

/**
 * The people who may sign in: listed with their role and state, created with a
 * temporary password shown once, and changed only within the API's rules —
 * never one's own account, never a protected one, never the last admin.
 */
const row = (page: import("@playwright/test").Page, username: string) =>
  page.getByRole("row", { name: username, exact: true })

test("lists every account with its role and state", async ({ page }) => {
  await page.goto("/manage/people")
  await expect(page.getByRole("heading", { level: 1, name: "People" })).toBeVisible()
  await expect(tableRows(page).first()).toBeVisible()

  await expect(row(page, "r.okafor")).toContainText("you")
  await expect(row(page, "m.hale")).toContainText("guardian-manager")
  await expect(row(page, "t.nguyen")).toContainText("Not signed in yet")
  await expect(row(page, "j.wren")).toContainText("Disabled")
  await expect(row(page, "kc-break-glass")).toContainText("Protected")
  await row(page, "kc-break-glass").getByRole("button", { name: "Why kc-break-glass is protected" }).click()
  await expect(page.getByText("holds realm-management realm-admin in Keycloak")).toBeVisible()

  // Nothing to do to one's own account, or to one guardian did not make.
  for (const username of ["r.okafor", "kc-break-glass"])
    await expect(row(page, username).getByRole("button", { name: /^(Edit|More|Disable|Enable)/ })).toHaveCount(0)

  // And the change record beneath.
  await expect(page.getByText("r.okafor changed the role of m.hale")).toBeVisible()
})

test("creates an account and shows its temporary password once", async ({ page }) => {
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
  await next.click()
  await form.getByRole("radio", { name: /^guardian-auditor/ }).check()
  await next.click()
  await expect(form.getByRole("definition").filter({ hasText: "guardian-auditor" })).toBeVisible()
  await form.getByRole("button", { name: "Create account" }).click()

  const shown = dialog(page, "Temporary password for a.kim")
  await expect(shown.getByRole("status", { name: "Temporary password" })).toHaveText(/\S{20}/)
  await expect(shown).toContainText("Shown once.")
  await shown.getByRole("button", { name: "I have handed it over" }).click()
  await expect(shown).toBeHidden()

  await expect(row(page, "a.kim")).toContainText("guardian-auditor")
  await expect(row(page, "a.kim")).toContainText("Not signed in yet")
  await expect(page.getByText("r.okafor created a.kim")).toBeVisible()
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
  await expect(toast(page, "a.kim is created — reset their password to hand one over.")).toBeVisible()
  await expect(dialog(page, "Temporary password for a.kim")).toHaveCount(0)
  await expect(row(page, "a.kim")).toContainText("Not signed in yet")
})

test("a reset password that lands after its dialog was closed is never shown", async ({ page }) => {
  await page.goto("/manage/people")
  const release = await holdAnswers(page, "**/api/guardian/accounts/*/password", "POST")
  await row(page, "j.wren").getByRole("button", { name: "More for j.wren" }).click()
  await page.getByRole("menuitem", { name: "Reset password…" }).click()
  const confirm = dialog(page, "Reset j.wren’s password?")
  await confirm.getByRole("button", { name: "Reset password" }).click()
  await expect(confirm.getByRole("button", { name: "Reset password" })).toBeDisabled()
  await page.keyboard.press("Escape")
  await expect(confirm).toBeHidden()

  release()
  await expect(toast(page, "j.wren’s password is reset — reset it again to hand one over.")).toBeVisible()
  await expect(dialog(page, "Temporary password for j.wren")).toHaveCount(0)
})

test("changes a role, disables, resets and deletes", async ({ page }) => {
  await page.goto("/manage/people")
  const act = async (username: string, item: string) => {
    await row(page, username).getByRole("button", { name: `More for ${username}` }).click()
    await page.getByRole("menuitem", { name: item }).click()
  }

  // The role is changed in its cell.
  await row(page, "m.hale").getByRole("button", { name: "Edit m.hale’s role" }).click()
  await row(page, "m.hale").getByLabel("Role for m.hale").selectOption("guardian-user")
  await row(page, "m.hale").getByRole("button", { name: "Save" }).click()
  await expect(toast(page, "m.hale is now guardian-user")).toBeVisible()
  await expect(row(page, "m.hale")).toContainText("guardian-user")

  // Disabling waits beside the state, and still asks.
  await row(page, "s.ibarra").getByRole("button", { name: "Disable" }).click()
  await dialog(page, "Disable s.ibarra?").getByRole("button", { name: "Disable account" }).click()
  await expect(row(page, "s.ibarra")).toContainText("Disabled")

  await act("j.wren", "Reset password…")
  await dialog(page, "Reset j.wren’s password?").getByRole("button", { name: "Reset password" }).click()
  await expect(dialog(page, "Temporary password for j.wren")).toContainText("Their sessions have ended.")
  await page.getByRole("button", { name: "I have handed it over" }).click()

  await act("t.nguyen", "Delete…")
  const del = dialog(page, "Delete t.nguyen?")
  const confirm = del.getByRole("button", { name: "Delete account" })
  await expect(confirm).toBeDisabled()
  await del.getByLabel("Type t.nguyen to confirm").fill("t.nguyen")
  await confirm.click()
  await expect(row(page, "t.nguyen")).toHaveCount(0)
  await expect(page.getByText("r.okafor deleted t.nguyen")).toBeVisible()
})

/**
 * A change is recorded before Keycloak is asked, so the record can say how it
 * went: one Keycloak refused reads failed, and one the API never settled -- it
 * stopped while Keycloak was answering -- reads not confirmed. A change that
 * was done says nothing more than it always has.
 */
test("the activity says which changes failed or were not confirmed", async ({ page }) => {
  await page.route("**/api/guardian/accounts/events*", async (route) => {
    const response = await route.fetch()
    const page = (await response.json()) as { items: object[]; next: string | null }
    await route.fulfill({
      response,
      json: {
        ...page,
        items: [
          { id: "x1", at: "2026-11-03T06:20:00Z", actor: "r.okafor", action: "signed-out", target: "t.nguyen", outcome: "failed", details: {}, sourceAddr: "10.4.0.12" },
          { id: "x2", at: "2026-11-03T06:12:00Z", actor: "r.okafor", action: "role-changed", target: "s.ibarra", outcome: "pending", details: { from: "guardian-auditor", to: "guardian-manager" }, sourceAddr: "10.4.0.12" },
          ...page.items,
        ],
      },
    })
  })
  await page.goto("/manage/people")

  const activity = page.locator("main").getByRole("table").filter({ hasText: "When (UTC)" })
  await expect(activity.getByRole("row").filter({ hasText: "signed out t.nguyen" })).toContainText("signed out t.nguyen · failed")
  await expect(activity.getByRole("row").filter({ hasText: "changed the role of s.ibarra" })).toContainText(
    "changed the role of s.ibarra · not confirmed",
  )
  await expect(activity.getByRole("row").filter({ hasText: "disabled j.wren" })).not.toContainText("·")

  await page.getByRole("searchbox", { name: "Search activity" }).fill("failed")
  await expect(activity.getByRole("row").filter({ hasText: "r.okafor" })).toHaveCount(1)
})

test("searches and filters the people, and says when nothing matches", async ({ page }) => {
  await page.goto("/manage/people")
  const people = page.locator("[data-slot=card]").filter({ hasText: "People" })
  await page.getByRole("searchbox", { name: "Search accounts" }).fill("hale")
  await expect(people.locator("tbody tr")).toHaveCount(1)
  await expect(row(page, "m.hale")).toBeVisible()

  await page.getByRole("searchbox", { name: "Search accounts" }).fill("")
  await page.getByRole("tablist", { name: "Filter accounts" }).getByRole("tab", { name: "Disabled 1" }).click()
  await expect(people.locator("tbody tr")).toHaveCount(1)
  await expect(row(page, "j.wren")).toBeVisible()

  await page.getByLabel("Role", { exact: true }).selectOption("guardian-admin")
  await expect(people.getByText("No account matches.")).toBeVisible()
  await people.getByRole("button", { name: "Clear filters" }).click()
  await expect(people.locator("tbody tr")).toHaveCount(6)
})
