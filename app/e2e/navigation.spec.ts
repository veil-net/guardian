import { dialog, expect, isMobile, nodeSheet, sidebar, tabBar, test } from "./fixtures"

const PAGES = [
  { link: "Dashboard", url: /\/dashboard$/, heading: "Dashboard" },
  { link: "Realms", url: /\/realms$/, heading: "Realms" },
  { link: "Nodes", url: /\/nodes$/, heading: "Nodes" },
  { link: "Renewals", url: /\/renewals$/, heading: "Renewals" },
  { link: "Telemetry", url: /\/telemetry$/, heading: "Telemetry" },
  { link: "PQC inventory", url: /\/inventory$/, heading: "PQC inventory" },
  { link: "office", url: /\/realms\/office$/, heading: "office" },
  { link: "Stack & compliance", url: /\/deployment$/, heading: "Stack & compliance" },
  { link: "Settings", url: /\/settings$/, heading: "Settings" },
]

test("every sidebar link reaches its page and marks itself current", async ({ page }) => {
  await page.goto("/dashboard")
  for (const p of PAGES) {
    const nav = await sidebar(page)
    await nav.getByRole("link", { name: p.link, exact: true }).click()
    await expect(page).toHaveURL(p.url)
    await expect(page.getByRole("heading", { level: 1, name: p.heading, exact: true })).toBeVisible()
    // A phone's slide-over gets out of the way once a page is picked.
    if (isMobile(page)) await expect(nav).toBeHidden()
    const current = (await sidebar(page)).getByRole("link", { name: p.link, exact: true })
    await expect(current).toHaveAttribute("data-active", "")
    if (isMobile(page)) await page.keyboard.press("Escape")
  }
})

test("the sidebar counts what needs attention", async ({ page }) => {
  await page.goto("/dashboard")
  const nav = await sidebar(page)
  await expect(nav.locator("li", { hasText: "Nodes" }).getByText("3 expiring")).toBeAttached()
  await expect(nav.locator("li", { hasText: "Renewals" }).getByText("4 refused")).toBeAttached()
  await expect(nav.locator("li", { hasText: "office" }).getByText("6 active nodes")).toBeAttached()
})

test("the breadcrumb leads back from an overlay realm", async ({ page }) => {
  await page.goto("/realms/field")
  const crumbs = page.getByRole("navigation", { name: "breadcrumb" })
  await expect(crumbs.getByText("field", { exact: true })).toHaveAttribute("aria-current", "page")
  await crumbs.getByRole("link", { name: "Realms" }).click()
  await expect(page).toHaveURL(/\/realms$/)
})

test("the sidebar collapses to icons with tooltips, by button and by Ctrl+B @desktop", async ({ page }) => {
  await page.goto("/dashboard")
  const wrapper = page.locator("[data-slot=sidebar][data-state]")
  await expect(wrapper).toHaveAttribute("data-state", "expanded")

  await page.locator("[data-slot=sidebar-trigger]").click()
  await expect(wrapper).toHaveAttribute("data-state", "collapsed")
  await page.locator("[data-slot=sidebar-container]").getByRole("link", { name: "Telemetry" }).hover()
  await expect(page.locator("[data-slot=tooltip-content]", { hasText: "Telemetry" })).toBeVisible()

  await page.keyboard.press("Control+b")
  await expect(wrapper).toHaveAttribute("data-state", "expanded")
})

test("the user menu names the one effective role, how long it waits idle, and signs out", async ({ page }) => {
  await page.goto("/dashboard")
  const nav = await sidebar(page)
  await nav.getByRole("button", { name: /Rhea Okafor/ }).click()
  const menu = page.getByRole("menu")
  await expect(menu.getByText("r.okafor · guardian-admin")).toBeVisible()
  await expect(menu.getByText("Signs out after 15 min idle · Keycloak")).toBeVisible()
  // The roles are cumulative, so the ones beneath it are not listed.
  await expect(menu.getByText("guardian-auditor")).toHaveCount(0)

  const account = menu.getByRole("menuitem", { name: "Account in Keycloak" })
  await expect(account).toHaveAttribute("target", "_blank")
  await expect(account).toHaveAttribute("rel", /noreferrer/)

  // It leaves before it forgets: nothing asks the API anything on the way out.
  const asked: string[] = []
  page.on("request", (r) => {
    if (r.url().includes("/api/guardian/")) asked.push(r.url())
  })
  await menu.getByRole("menuitem", { name: "Log out" }).click()
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByText(/^Sign in to /)).toBeVisible()
  expect(asked).toEqual([])
})

test("Ctrl+K jumps to a page, a node or an action from anywhere", async ({ page }) => {
  await page.goto("/dashboard")
  // The shortcut is heard once the console is up.
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible()
  const palette = dialog(page, "Search or jump to")
  const search = palette.getByRole("combobox", { name: "Search or jump to" })

  // A node opens its sheet where the operator is.
  await page.keyboard.press("Control+k")
  await expect(search).toBeFocused()
  await search.fill("ws-ops-03")
  await expect(palette.getByRole("option", { name: /ws-ops-03/ })).toHaveAttribute("aria-selected", "true")
  await search.press("Enter")
  await expect(palette).toBeHidden()
  await expect(nodeSheet(page, "ws-ops-03")).toBeVisible()
  await expect(page).toHaveURL(/\/dashboard$/)
  await page.keyboard.press("Escape")

  // The arrows move through what matches; Enter opens it.
  await page.getByRole("button", { name: "Search or jump to" }).click()
  await search.fill("re")
  const options = palette.getByRole("option")
  await expect(options.first()).toHaveAttribute("aria-selected", "true")
  await search.press("ArrowDown")
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true")
  await search.fill("renewals")
  await search.press("Enter")
  await expect(page).toHaveURL(/\/renewals$/)

  // An action opens the flow its page opens; nothing matched says so.
  await page.keyboard.press("Control+k")
  await search.fill("zzz")
  await expect(palette.getByText("Nothing matches “zzz”.")).toBeVisible()
  await search.fill("commission")
  await search.press("Enter")
  await expect(dialog(page, /Commission/)).toBeVisible()
})

test("the jump list offers only what the role may do", async ({ page }) => {
  await page.goto("/dashboard")
  await page.getByRole("button", { name: "Search or jump to" }).click()
  const palette = dialog(page, "Search or jump to")
  // An admin of a standalone guardian: every action, every page.
  for (const name of ["Commission node", "New sub-realm", "Create account", "Accounts"])
    await expect(palette.getByRole("option", { name, exact: true })).toBeVisible()
})

test("a phone moves between pages with the tab bar, and More opens the rest", async ({ page }) => {
  test.skip(!isMobile(page), "the tab bar is a phone's")
  await page.goto("/dashboard")
  const tabs = tabBar(page)
  await expect(tabs.getByRole("link", { name: "Dashboard" })).toHaveAttribute("aria-current", "page")
  await expect(tabs.getByRole("link", { name: /^Nodes 3 expiring$/ })).toBeVisible()

  await tabs.getByRole("link", { name: /^Nodes/ }).click()
  await expect(page).toHaveURL(/\/nodes$/)
  await expect(tabs.getByRole("link", { name: /^Nodes/ })).toHaveAttribute("aria-current", "page")

  // A realm's own page is under Realms.
  await page.goto("/realms/office")
  await expect(tabs.getByRole("link", { name: "Realms" })).toHaveAttribute("aria-current", "page")

  const nav = await sidebar(page)
  await nav.getByRole("link", { name: "Telemetry", exact: true }).click()
  await expect(page).toHaveURL(/\/telemetry$/)
  await expect(tabs.getByRole("link", { name: "Dashboard" })).not.toHaveAttribute("aria-current", "page")
})

test("a wide screen has no tab bar @desktop", async ({ page }) => {
  test.skip(isMobile(page), "a phone has one")
  await page.goto("/dashboard")
  await expect(tabBar(page)).toBeHidden()
})

test.describe("theme", () => {
  test("the header toggle switches to dark and is remembered", async ({ page }) => {
    await page.goto("/dashboard")
    const html = page.locator("html")
    await expect(html).not.toHaveClass(/\bdark\b/)
    await page.getByRole("button", { name: "Dark mode" }).click()
    await expect(html).toHaveClass(/\bdark\b/)
    await page.reload()
    await expect(html).toHaveClass(/\bdark\b/)
    await page.getByRole("button", { name: "Light mode" }).click()
    await expect(html).not.toHaveClass(/\bdark\b/)
  })

  test.describe("with a dark system preference", () => {
    test.use({ colorScheme: "dark" })
    test("starts dark with nothing stored", async ({ page }) => {
      await page.goto("/login")
      await expect(page.locator("html")).toHaveClass(/\bdark\b/)
    })
  })
})
