import { expect, isMobile, sidebar, test } from "./fixtures"

const PAGES = [
  { link: "Dashboard", url: /\/dashboard$/, heading: "Dashboard" },
  { link: "Realms", url: /\/realms$/, heading: "Realms" },
  { link: "Nodes", url: /\/nodes$/, heading: "Nodes" },
  { link: "Renewals", url: /\/renewals$/, heading: "Renewals" },
  { link: "Telemetry", url: /\/telemetry$/, heading: "Telemetry" },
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
