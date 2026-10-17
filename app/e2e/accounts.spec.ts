import { dialog, expect, holdAnswers, tableRows, test, toast } from "./fixtures"

/**
 * The people who may sign in: listed with their role and state, created with a
 * temporary password shown once, and changed only within the API's rules —
 * never one's own account, never a protected one, never the last admin.
 */
const row = (page: import("@playwright/test").Page, username: string) =>
  page.getByRole("row", { name: username, exact: true })

test("lists every account with its role and state", async ({ page }) => {
  await page.goto("/accounts")
  await expect(page.getByRole("heading", { level: 1, name: "Accounts" })).toBeVisible()
  await expect(tableRows(page).first()).toBeVisible()

  await expect(row(page, "r.okafor")).toContainText("you")
  await expect(row(page, "m.hale")).toContainText("guardian-manager")
  await expect(row(page, "t.nguyen")).toContainText("Not signed in yet")
  await expect(row(page, "j.wren")).toContainText("Disabled")
  await expect(row(page, "kc-break-glass")).toContainText("Protected")
  await expect(row(page, "kc-break-glass")).toContainText("realm-admin")

  // Nothing to do to one's own account, or to one guardian did not make.
  await expect(row(page, "r.okafor").getByRole("button", { name: /^Change/ })).toHaveCount(0)
  await expect(row(page, "kc-break-glass").getByRole("button", { name: /^Change/ })).toHaveCount(0)

  // And the change record beneath.
  await expect(page.getByText("r.okafor changed the role of m.hale")).toBeVisible()
})

test("creates an account and shows its temporary password once", async ({ page }) => {
  await page.goto("/accounts")
  await page.getByRole("button", { name: "Create account" }).click()
  const form = dialog(page, "Create account")
  const create = form.getByRole("button", { name: "Create account" })

  await form.getByLabel("Username").fill("Not Valid")
  await create.click()
  await expect(form.getByRole("alert")).toContainText("lowercase letters")

  await form.getByLabel("Username").fill("m.hale")
  await form.getByLabel("First name").fill("Morgan")
  await form.getByLabel("Last name").fill("Again")
  await create.click()
  await expect(form.getByRole("alert")).toHaveText("An account named m.hale already exists")

  await form.getByLabel("Username").fill("a.kim")
  await form.getByLabel("Role").selectOption("guardian-auditor")
  await create.click()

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
  await page.goto("/accounts")
  const release = await holdAnswers(page, "**/api/guardian/accounts", "POST")
  await page.getByRole("button", { name: "Create account" }).click()
  const form = dialog(page, "Create account")
  await form.getByLabel("Username").fill("a.kim")
  await form.getByLabel("First name").fill("Ari")
  await form.getByLabel("Last name").fill("Kim")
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
  await page.goto("/accounts")
  const release = await holdAnswers(page, "**/api/guardian/accounts/*/password", "POST")
  await row(page, "j.wren").getByRole("button", { name: "Change j.wren" }).click()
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
  await page.goto("/accounts")
  const act = async (username: string, item: string) => {
    await row(page, username).getByRole("button", { name: `Change ${username}` }).click()
    await page.getByRole("menuitem", { name: item }).click()
  }

  await act("m.hale", "Change role…")
  const role = dialog(page, "Change m.hale’s role")
  await role.getByLabel("Role").selectOption("guardian-user")
  await role.getByRole("button", { name: "Change role" }).click()
  await expect(toast(page, "m.hale is now guardian-user")).toBeVisible()
  await expect(row(page, "m.hale")).toContainText("guardian-user")

  await act("s.ibarra", "Disable…")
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
