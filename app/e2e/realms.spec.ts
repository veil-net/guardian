import { dialog, expect, expectNoOverlay, guardianAs, holdAnswers, isMobile, sidebar, tabBar, test, toast } from "./fixtures"

test("the tree shows the guardian realm over its sub-realms", async ({ page }) => {
  await page.goto("/protect/realms")
  const main = page.locator("main")
  // A row a realm, the sub-realms under the guardian realm; on a phone, an indented list of links.
  if (!isMobile(page)) {
    const tree = main.getByRole("table")
    await expect(tree.getByRole("row").nth(1)).toContainText("Guardian realm")
    await expect(tree.getByRole("row").nth(1)).toContainText("Root key held here")
    await expect(tree.getByRole("row").nth(1)).toContainText("Genesis nodes")
    await expect(tree.getByRole("row", { name: /^lab/ })).toContainText("Shared with office")
    // Every node in service counts in a realm's total; a phone that is away is said apart from one not reporting.
    await expect(tree.getByRole("row", { name: /^field/ })).toContainText("4of 6 · 1 not reporting · 1 away")
    await expect(tree.getByRole("row", { name: /^office/ })).toContainText("5of 6 · 1 not reporting")
  } else {
    await expect(main.getByRole("link", { name: /^Guardian realm/ })).toBeVisible()
    await expect(main.getByRole("link", { name: /^field/ })).toContainText("4 of 6 · 1 not reporting · 1 away")
  }
  const connected = main.getByRole("region", { name: "Realms at a glance" }).getByRole("group", { name: "Nodes · Connected" })
  await expect(connected).toContainText("15of 18 nodes reporting")
  await expect(connected.getByRole("listitem")).toHaveText(["15connected", "2not reporting", "1away"])
  for (const name of ["office", "field", "lab"]) {
    await expect(main.getByRole("link", { name: new RegExp(`^${name}`) })).toBeVisible()
  }
  await expect(main.getByRole("region", { name: "Realms at a glance" })).toContainText("7 dlab, until 1 Oct 2026")
  await main.getByRole("link", { name: /^field/ }).click()
  await expect(page).toHaveURL(/\/protect\/realms\/field$/)
})

/**
 * The run cut: after a downgrade to pathLen 0 the sub-realms are still there and
 * nothing renews them. The page says so -- not that sub-realms are unavailable,
 * which is what a tier that never had any reads -- and why, in the tip.
 */
test("after a downgrade, says the sub-realms can no longer be renewed, and what follows", async ({ page }) => {
  await guardianAs(page, { pathLen: 0 })
  await page.goto("/protect/realms")
  const main = page.locator("main")

  await expect(main.getByText("These 3 sub-realms can no longer be renewed.")).toBeVisible()
  await expect(main.getByText(/not available on/)).toHaveCount(0)
  await expect(main.getByText("No new sub-realms")).toBeVisible()
  await expect(main.getByRole("button", { name: "New sub-realm" })).toBeDisabled()

  await main.getByRole("button", { name: "What happens when they expire" }).click()
  const tip = page.locator("[data-slot=tooltip-content]")
  await expect(tip).toContainText("cut from the guardian realm")
  await expect(tip).toContainText("its nodes continue to work with each other")

  // Still in sight, with their nodes: the fleet runs on, cut at each date.
  for (const name of ["office", "field", "lab"]) {
    await expect(main.getByRole("link", { name: new RegExp(`^${name}`) })).toBeVisible()
  }
})

test("an overlay realm lists its machines, its figures lead on, and a machine opens", async ({ page }) => {
  await page.goto("/protect/realms/office")
  await expect(page.getByText("6 commissioned · all members")).toBeVisible()
  const figures = page.getByRole("region", { name: "office at a glance" })
  // The realm's nodes; its recent renewals are a table of their own.
  const nodeRows = () => page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: /^Nodes/ }) }).locator("tbody tr")
  await expect(figures).toContainText("5of 6")
  await expect(figures.getByRole("img", { name: "office delegation remaining" })).toBeVisible()
  await expect(figures.getByRole("group", { name: "Delegation · Left" })).toContainText("85 duntil 18 Dec 2026")
  await expect(nodeRows()).toHaveCount(6)
  await expect(nodeRows().filter({ hasText: "gateway-2" })).toContainText("Morgan Hale")
  await expect(nodeRows().filter({ hasText: "ws-ops-03" })).toContainText("Not reporting")
  await page.getByRole("searchbox", { name: "Search nodes in office" }).fill("gateway")
  await expect(nodeRows()).toHaveCount(2)
  await page.getByRole("button", { name: "Open gateway-2" }).click()
  await expect(page.getByRole("heading", { name: "gateway-2", exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await figures.getByRole("link", { name: /^Expiring/ }).click()
  await expect(page).toHaveURL(/\/protect\/nodes\?filter=expiring&realm=office$/)
  await expect(page.getByRole("tab", { name: "Expiring 1" })).toHaveAttribute("aria-selected", "true")
})

test("a realm with a phone that is away counts it apart, its lapsed credential asked of nobody", async ({ page }) => {
  await page.goto("/protect/realms/field")
  await expect(page.getByText("6 commissioned · all members")).toBeVisible()
  const figures = page.getByRole("region", { name: "field at a glance" })
  // Six in service: four connected, rugged-04 not reporting, and phone-ana away.
  const connected = figures.getByRole("group", { name: "Nodes · Connected" })
  await expect(connected).toContainText("4of 6 nodes reporting")
  await expect(connected.getByRole("listitem")).toHaveText(["4connected", "1not reporting", "1away"])
  // rugged-04 expired and rugged-03 within 7 days need someone; the phone's lapsed credential renews on its next start.
  const credentials = figures.getByRole("group", { name: "Nodes · Credentials" })
  await expect(credentials).toContainText("2of 6 need attention")
  await expect(credentials.getByRole("listitem")).toHaveText(["1expired", "1expires within 7 days", "3healthy", "1lapsed"])
  await expect(credentials.getByRole("img")).toHaveAccessibleName("1 expired, 1 expire within 7 days, 3 healthy, 1 lapsed")
  await credentials.getByRole("button", { name: "About lapsed credentials" }).click()
  await expect(page.locator("[data-slot=tooltip-content]")).toContainText("lapsed, not expired")

  const nodeRows = page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: /^Nodes/ }) }).locator("tbody tr")
  const phone = nodeRows.filter({ hasText: "phone-ana" })
  await expect(phone).toContainText("Phone")
  await expect(phone).toContainText("Away")
  await expect(phone).toContainText("Lapsed")
  await figures.getByRole("link", { name: /^Expiring/ }).click()
  await expect(page).toHaveURL(/\/protect\/nodes\?filter=expiring&realm=field$/)
  await expect(page.getByRole("tab", { name: "Expiring 2" })).toHaveAttribute("aria-selected", "true")
})

test("archiving waits until no node in the realm is active, and says so beside the button", async ({ page }) => {
  await page.goto("/protect/realms/office")
  const end = page.getByRole("region", { name: "Archive office" })
  await expect(end).toContainText("no further nodes can be commissioned into it")
  await expect(end.getByRole("button", { name: "Archive realm" })).toBeDisabled()
  await expect(end.getByRole("button", { name: "Archive realm" })).toHaveAccessibleDescription("Revoke its 6 active nodes first.")
})

test("commissioning from an overlay realm starts in that realm", async ({ page }) => {
  await page.goto("/protect/realms/field")
  await page.getByRole("button", { name: "Commission node" }).click()
  await expect(dialog(page, "Commission node").getByRole("radio", { name: /^field/ })).toBeChecked()
})

test("mints, renames and archives a sub-realm", async ({ page }) => {
  await page.goto("/protect/realms")
  await page.getByRole("button", { name: "New sub-realm" }).click()
  const form = dialog(page, "New sub-realm")
  const next = form.getByRole("button", { name: "Next" })
  const range = form.getByLabel("Address range", { exact: true })

  // Each step is checked before the next.
  await next.click()
  await expect(form.getByRole("alert")).toHaveText("Enter a name for the sub-realm.")
  await form.getByLabel("Name", { exact: true }).fill("office")
  await next.click()
  await expect(form.getByRole("alert")).toHaveText("An active realm named office already exists.")
  await form.getByLabel("Name", { exact: true }).fill("depot")
  await next.click()
  await range.fill("10.40.0/24")
  await next.click()
  await expect(form.getByRole("alert")).toHaveText("Enter the range in CIDR notation, for example 10.40.0.0/24.")
  await range.fill("10.40.0.7/24")
  await next.click()
  await expect(form.getByRole("alert")).toHaveText("Host bits are set. Use 10.40.0.0/24.")
  await range.fill("10.40.0.0/24")
  await next.click()
  await expect(form).toContainText("Creating a sub-realm uses a delegation level")
  await expect(form.getByRole("definition").filter({ hasText: "10.40.0.0/24" })).toBeVisible()
  await form.getByRole("button", { name: "Create sub-realm" }).click()

  await expect(page).toHaveURL(/\/protect\/realms\/depot$/)
  // The dialog closes as any does, over the new realm's page: its review's own
  // "Change name" is gone before the page's "Edit name" is asked for.
  await expect(form).toBeHidden()
  await expect(toast(page, "Sub-realm depot created")).toBeVisible()
  await expect(page.getByText("No nodes commissioned")).toBeVisible()
  // The header names where it is, beneath Protect's Realms.
  const crumbs = page.getByRole("navigation", { name: "breadcrumb" })
  await expect(crumbs.getByText("depot", { exact: true })).toHaveAttribute("aria-current", "page")
  await expect(crumbs.getByRole("link", { name: "Realms" })).toHaveAttribute("href", "/protect/realms")

  // Renamed where the name shows, and described beneath it.
  await page.getByRole("button", { name: "Edit name" }).click()
  const rename = page.getByRole("form", { name: "Edit name" })
  await rename.getByLabel("Name").fill("depot/east")
  await rename.getByRole("button", { name: "Save" }).click()
  await expect(rename.getByRole("alert")).toHaveText("Use letters, numbers, spaces, hyphens and underscores (up to 64 characters).")
  await rename.getByLabel("Name").fill("depot east")
  await rename.getByLabel("Name").press("Enter")
  await expect(page.getByRole("heading", { level: 1, name: "depot east" })).toBeVisible()
  await expect(toast(page, "Realm renamed. Its realm ID and range are unchanged.")).toBeVisible()
  await expect(page.getByRole("button", { name: "Edit name" })).toBeFocused()

  await page.getByRole("button", { name: "Edit description" }).click()
  await page.getByRole("form", { name: "Edit description" }).getByLabel("Description").fill("East depot scanners")
  await page.getByRole("form", { name: "Edit description" }).getByRole("button", { name: "Save" }).click()
  await expect(page.getByText("East depot scanners")).toBeVisible()
  await expectNoOverlay(page)

  // Archiving is the page's last section, and with no node in it, open to an admin.
  await page.getByRole("region", { name: "Archive depot east" }).getByRole("button", { name: "Archive realm" }).click()
  await expect(dialog(page, "Archive depot east?")).toContainText("Not possible. The delegation level it used is not restored.")
  await dialog(page, "Archive depot east?").getByRole("button", { name: "Archive realm" }).click()
  await expect(page).toHaveURL(/\/protect\/realms$/)
  await expect(page.getByText("archived 23 Sep 2026")).toBeVisible()

  // The name is free again; the id is not.
  await page.getByRole("button", { name: "New sub-realm" }).click()
  const again = dialog(page, "New sub-realm")
  await again.getByLabel("Name", { exact: true }).fill("depot")
  await again.getByRole("button", { name: "Next" }).click()
  await again.getByLabel("Address range", { exact: true }).fill("10.41.0.0/24")
  await again.getByRole("button", { name: "Next" }).click()
  await again.getByRole("button", { name: "Create sub-realm" }).click()
  await expect(page).toHaveURL(/\/protect\/realms\/depot-2$/)
})

test("minting a sub-realm keeps the console up while the new realm's reads come in", async ({ page }) => {
  // The new realm's own reads -- its machines, its renewals -- held: the console must not wait on them.
  const release = await holdAnswers(page, "**/api/guardian/realms/depot/**")
  await page.goto("/protect/realms")
  await page.getByRole("button", { name: "New sub-realm" }).click()
  const form = dialog(page, "New sub-realm")
  await form.getByLabel("Name", { exact: true }).fill("depot")
  await form.getByRole("button", { name: "Next" }).click()
  await form.getByLabel("Address range", { exact: true }).fill("10.40.0.0/24")
  await form.getByRole("button", { name: "Next" }).click()
  await form.getByRole("button", { name: "Create sub-realm" }).click()

  // The dialog closes as any does and the new realm opens, in the console as it stood: the shell, not its skeleton.
  await expect(page).toHaveURL(/\/protect\/realms\/depot$/)
  await expect(page.getByRole("heading", { level: 1, name: "depot", exact: true })).toBeVisible()
  await expectNoOverlay(page)
  await expect(toast(page, "Sub-realm depot created")).toBeVisible()
  await expect(isMobile(page) ? tabBar(page) : sidebar(page)).toBeVisible()
  await expect(page.getByRole("status").filter({ hasText: "Loading fleet data" })).toHaveCount(0)

  release()
  await expect(page.getByText("No nodes commissioned")).toBeVisible()
})

test("the guardian realm cannot be renamed or archived", async ({ page }) => {
  await page.goto("/protect/realms/g")
  await expect(page.getByRole("button", { name: "Commission node" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Edit name" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Archive" })).toHaveCount(0)
})

test("an unknown overlay realm says so and leads back", async ({ page }) => {
  await page.goto("/protect/realms/nope")
  await page.locator("[data-slot=empty]").getByRole("link", { name: "Realms" }).click()
  await expect(page).toHaveURL(/\/protect\/realms$/)
})
