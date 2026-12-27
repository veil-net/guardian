import type { Page } from "@playwright/test"

import { asRole, dialog, expect, isMobile, nodeSheet, rail, sidebar, tabBar, test } from "./fixtures"

/**
 * A manager runs the realms they operate as an admin would, but for the realms
 * themselves: Manage's people, service accounts, certificates and activity
 * within their reach, Discover's TLS endpoints of their own, and the Audit
 * product to read. A user sees what their nodes need, and no realm's pages.
 */

/** The products a role may use, as the rail or the phone's tab bar lists them. */
const products = (page: Page) => (isMobile(page) ? tabBar(page) : rail(page))

/** The people listed: the table's rows on a wide screen, the list's on a phone. */
const people = (page: Page) => page.locator("main tbody tr, main ul[aria-label=People] > li").filter({ visible: true })

test("a manager of some realms has Manage for them and the Audit product to read", async ({ page }) => {
  await asRole(page, "scoped-manager")
  await page.goto("/overview")
  const expected = isMobile(page)
    ? ["Discovery", "Defence", "Network", "Data", "Manage", "Audit"]
    : ["Overview", "Discovery", "Defence", "Network", "Data", "Manage", "Audit"]
  for (const name of expected)
    await expect(products(page).getByRole("link", { name, exact: true })).toBeVisible()
  for (const name of ["Stack & compliance", "Settings"]) await expect(products(page).getByRole("link", { name, exact: true })).toHaveCount(0)

  await page.goto("/manage")
  if (!isMobile(page))
    for (const name of ["People", "Service accounts", "Certificates", "Authorities", "Activity"])
      await expect(sidebar(page).getByRole("link", { name, exact: true })).toBeVisible()

  // The Audit product, read whole: nothing in it is theirs to start.
  await page.goto("/audit/reviews")
  await expect(page.getByRole("heading", { level: 1, name: "Reviews" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Start access review" })).toHaveCount(0)

  // Activity, in their scope.
  await page.goto("/manage/activity")
  await expect(page.getByRole("heading", { level: 1, name: "Activity" })).toBeVisible()
  await expect(page.getByText("Auditor or Manager role required")).toHaveCount(0)

  // Discover's TLS endpoints: theirs, and they have watched none.
  await page.goto("/discover/endpoints")
  await expect(page.getByRole("heading", { level: 1, name: "TLS endpoints" })).toBeVisible()
  await expect(page.getByText("Auditor or Manager role required")).toHaveCount(0)
})

test("a manager makes a user with a new node in their realm, and then sees only them", async ({ page }) => {
  await asRole(page, "scoped-manager")
  await page.goto("/manage/people")
  // Nobody owns a node in lab yet but its manager's colleagues, who are no users.
  await expect(page.getByText("Users who own a node in your realms, and their sign-in state.")).toBeVisible()
  await expect(people(page)).toHaveCount(0)
  await expect(page.getByRole("combobox", { name: "Role" })).toHaveCount(0)

  await page.getByRole("button", { name: "Create user" }).first().click()
  const form = dialog(page, "Create user")
  const next = form.getByRole("button", { name: "Next" })
  await form.getByLabel("Username").fill("a.kim")
  await form.getByLabel("First name").fill("Ari")
  await form.getByLabel("Last name").fill("Kim")
  await next.click()
  // Only the realms they operate.
  await expect(form.getByLabel("Realm", { exact: true }).locator("option")).toHaveText(["lab"])
  await next.click()
  await expect(form.getByRole("alert")).toHaveText("Enter a name for the node.")
  await form.getByLabel("Node name").fill("bench-1")
  await next.click()
  await expect(form.getByRole("alert")).toHaveText("An active node named bench-1 already exists in this realm.")
  await form.getByLabel("Node name").fill("bench-4")
  await next.click()
  await expect(form).toContainText(/Role\s*User/)
  await expect(form).toContainText(/Node\s*bench-4, commissioned now/)
  await form.getByRole("button", { name: "Create user" }).click()

  const shown = dialog(page, "Temporary password for a.kim")
  await expect(shown.getByRole("status", { name: "Temporary password" })).toHaveText(/\S{20}/)
  await shown.getByRole("button", { name: "Done" }).click()

  await expect(people(page)).toHaveCount(1)
  await expect(people(page).first()).toContainText("a.kim")
  await expect(people(page).first()).toContainText(isMobile(page) ? "1 node" : "bench-4")

  // A manager's list has no role to choose, so an address that names one changes nothing (U16).
  await page.goto("/manage/people?role=guardian-admin")
  await expect(people(page)).toHaveCount(1)
})

test("a manager gives a user an existing node in their realm instead", async ({ page }) => {
  await asRole(page, "manager")
  await page.goto("/manage/people")
  await page.getByRole("button", { name: "Create user" }).first().click()
  const form = dialog(page, "Create user")
  const next = form.getByRole("button", { name: "Next" })
  await form.getByLabel("Username").fill("b.lee")
  await form.getByLabel("First name").fill("Bo")
  await form.getByLabel("Last name").fill("Lee")
  await next.click()
  await form.getByLabel("Realm", { exact: true }).selectOption({ label: "lab" })
  await form.getByRole("radio", { name: /^Give them a node in this realm/ }).check()
  await next.click()
  await expect(form.getByRole("alert")).toHaveText("Choose the node they will own.")
  await form.getByLabel("Node", { exact: true }).selectOption({ label: "bench-3 · m.hale" })
  await next.click()
  await expect(form).toContainText(/Node\s*bench-3, taken from m.hale/)
  await form.getByRole("button", { name: "Create user" }).click()
  await dialog(page, "Temporary password for b.lee").getByRole("button", { name: "Done" }).click()
  await expect(people(page).filter({ hasText: "b.lee" })).toContainText(isMobile(page) ? "1 node" : "bench-3")
  // A manager's list holds users alone: no admin, manager or auditor.
  for (const name of ["m.hale", "s.ibarra", "kc-break-glass"]) await expect(people(page).filter({ hasText: name })).toHaveCount(0)
})

test("a user whose only node in the manager's realm is revoked, and who runs none elsewhere, stays theirs (managedPeople)", async ({ page }) => {
  await asRole(page, "scoped-manager")
  await page.goto("/manage/people")
  await page.getByRole("button", { name: "Create user" }).first().click()
  const form = dialog(page, "Create user")
  const next = form.getByRole("button", { name: "Next" })
  await form.getByLabel("Username").fill("a.kim")
  await form.getByLabel("First name").fill("Ari")
  await form.getByLabel("Last name").fill("Kim")
  await next.click()
  await next.click()
  await form.getByLabel("Node name").fill("bench-4")
  await next.click()
  await form.getByRole("button", { name: "Create user" }).click()
  await dialog(page, "Temporary password for a.kim").getByRole("button", { name: "Done" }).click()
  await expect(people(page).filter({ hasText: "a.kim" })).toHaveCount(1)

  await page.goto("/network/nodes")
  await page.getByRole("button", { name: "Open bench-4" }).first().click()
  await nodeSheet(page, "bench-4").getByRole("button", { name: "Revoke" }).click()
  const confirm = dialog(page, "Revoke bench-4?")
  await confirm.getByLabel(/to confirm/).fill("bench-4")
  await confirm.getByRole("button", { name: "Revoke node" }).click()
  await expect(confirm).toBeHidden()

  // As the API's managedPeople: only revoked nodes there and no active one anywhere still makes them the manager's.
  await page.goto("/manage/people")
  await expect(people(page).filter({ hasText: "a.kim" })).toHaveCount(1)
})

test("a manager of some realms sees and makes only service accounts within their realms and privileges", async ({ page }) => {
  await asRole(page, "scoped-manager")
  await page.goto("/manage/service-accounts")
  // Every fixture account reaches every realm, or realms of its own making: none is theirs.
  for (const name of ["soc-flow-analyst", "sandbox-provisioner"]) await expect(page.getByText(name, { exact: true })).toHaveCount(0)

  await page.getByRole("button", { name: "Create service account" }).first().click()
  const form = dialog(page, "Create service account")
  await form.getByLabel("Name").fill("lab-bot")
  await form.getByRole("button", { name: "Next" }).click()
  // Their privileges only: no agent's plan, no blocking.
  await expect(form.getByLabel("PQC inventory is read-only")).toBeVisible()
  await expect(form.getByLabel("Node control is read-only")).toBeVisible()
  await form.getByRole("button", { name: "Next" }).click()
  // Their realms only, and no wider boundary.
  await expect(form.getByRole("radio", { name: /^All realms/ })).toHaveCount(0)
  await expect(form.getByRole("radio", { name: /^Specific sub-realms/ })).toBeChecked()
})

test("a manager works with the certificate authorities they made, and makes their own", async ({ page }) => {
  await asRole(page, "scoped-manager")
  await page.goto("/manage/authorities")
  await expect(page.getByText("No certificate authority")).toBeVisible()
  await expect(page.getByRole("button", { name: "New authority" }).first()).toBeVisible()

  // A manager of every realm is r.okafor in the fixtures: m.hale's authority is not theirs.
  await asRole(page, "manager")
  await page.goto("/manage/authorities")
  await expect(page.getByRole("heading", { name: "Northern Command" }).first()).toBeVisible()
  await expect(page.getByRole("heading", { name: "Lab", exact: true })).toHaveCount(0)
})

test("a user sees their own nodes, with no owner to choose and no realm's pages", async ({ page }) => {
  await asRole(page, "user")
  await page.goto("/network/nodes")
  await expect(page.getByText("Your nodes, with their current status.")).toBeVisible()
  await expect(page.getByRole("combobox", { name: "Owner" })).toHaveCount(0)
  await expect(page.getByRole("columnheader", { name: "Owner" })).toHaveCount(0)
  if (!isMobile(page))
    for (const name of ["Realms", "Policies", "Access", "Renewals"]) await expect(sidebar(page).getByRole("link", { name, exact: true })).toHaveCount(0)
  for (const path of ["/network/realms", "/network/access"]) {
    await page.goto(path)
    await expect(page.getByText("Manager role required")).toBeVisible()
  }
  await page.goto("/network/policies")
  await expect(page.getByText("Manager or Auditor role required")).toBeVisible()
})

test("a manager of every realm has no realm credential card: the delegation is the stack's (U3)", async ({ page }) => {
  await asRole(page, "manager")
  for (const path of ["/overview", "/network"]) {
    await page.goto(path)
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible()
    await expect(page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: /^Guardian credential/ }) }), path).toHaveCount(0)
  }
})

test("a user meets no link to a realm's page: not on the map, a node's panel or the jump list (U4, U7)", async ({ page }) => {
  await asRole(page, "user")
  await page.goto("/network")
  const map = page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: /^Network map/ }) })
  await map.getByRole("button", { name: "List view" }).click()
  const own = map.getByRole("button", { name: /^Open ws-ops-01/ })
  await own.scrollIntoViewIfNeeded()
  await expect(page.locator('a[href^="/network/realms"]')).toHaveCount(0)
  await own.click()
  await expect(nodeSheet(page, "ws-ops-01")).toBeVisible()
  await expect(nodeSheet(page, "ws-ops-01")).toContainText("office")
  await expect(nodeSheet(page, "ws-ops-01").locator('a[href^="/network/realms"]')).toHaveCount(0)
  await page.keyboard.press("Escape")

  await page.getByRole("button", { name: "Search or jump to" }).click()
  const palette = dialog(page, "Search or jump to")
  await palette.getByRole("combobox", { name: "Search or jump to" }).fill("field")
  await expect(palette.getByRole("group", { name: "Realms" })).toHaveCount(0)
})

test("a manager's jump list offers what they may make: a user, a service account, an authority (U7)", async ({ page }) => {
  await asRole(page, "scoped-manager")
  await page.goto("/manage")
  await page.getByRole("button", { name: "Search or jump to" }).click()
  const palette = dialog(page, "Search or jump to")
  for (const name of ["Create user", "Create service account", "New authority"])
    await expect(palette.getByRole("option", { name: new RegExp(`^${name}`) })).toHaveCount(1)
  await expect(palette.getByRole("option", { name: /^Create account/ })).toHaveCount(0)
})
