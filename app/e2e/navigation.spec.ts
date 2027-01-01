import {
  accountMenu,
  asRole,
  dialog,
  expect,
  isMobile,
  nodeSheet,
  openPage,
  productPages,
  rail,
  sidebar,
  tabBar,
  test,
} from "./fixtures"

/** Every page the shell links to, by product: its rail mark, its sidebar link, where it lands and its heading. */
const PAGES = [
  { product: "Overview", url: /\/overview$/, heading: "Overview" },
  { product: "Discovery", url: /\/discover$/, heading: "Discover" },
  { product: "Discovery", page: "Inventory", url: /\/discover\/inventory$/, heading: "Inventory" },
  { product: "Discovery", page: "Migration plan", url: /\/discover\/plan$/, heading: "Migration plan" },
  { product: "Discovery", page: "TLS endpoints", url: /\/discover\/endpoints$/, heading: "TLS endpoints" },
  { product: "Discovery", page: "Reports", url: /\/discover\/reports$/, heading: "Reports" },
  { product: "Discovery", page: "PQC Agent", url: /\/discover\/agent$/, heading: "PQC Agent" },
  { product: "Defence", url: /\/defence$/, heading: "Defence" },
  { product: "Defence", page: "Protections & traps", url: /\/defence\/protections$/, heading: "Protections" },
  { product: "Defence", page: "Defence nodes", url: /\/defence\/nodes$/, heading: "Defence nodes" },
  { product: "Defence", page: "Intrusion Agent", url: /\/defence\/agent$/, heading: "Intrusion Agent" },
  { product: "Network", url: /\/network$/, heading: "Network" },
  { product: "Network", page: "Nodes", url: /\/network\/nodes$/, heading: "Nodes" },
  { product: "Network", page: "Realms", url: /\/network\/realms$/, heading: "Realms" },
  { product: "Network", page: "Policies", url: /\/network\/policies$/, heading: "Network policies" },
  { product: "Network", page: "Telemetry", url: /\/network\/telemetry$/, heading: "Telemetry" },
  { product: "Network", page: "Access", url: /\/network\/access$/, heading: "Access" },
  { product: "Network", page: "Renewals", url: /\/network\/renewals$/, heading: "Renewals" },
  { product: "Data", url: /\/data$/, heading: "Data" },
  { product: "Data", page: "Buckets", url: /\/data\/buckets$/, heading: "Buckets" },
  { product: "Data", page: "Activity", url: /\/data\/audit$/, heading: "Activity" },
  { product: "Manage", url: /\/manage$/, heading: "Manage" },
  { product: "Manage", page: "People", url: /\/manage\/people$/, heading: "People" },
  { product: "Manage", page: "Service accounts", url: /\/manage\/service-accounts$/, heading: "Service accounts" },
  { product: "Manage", page: "Certificates", url: /\/manage\/certificates$/, heading: "Certificates" },
  { product: "Manage", page: "Authorities", url: /\/manage\/authorities$/, heading: "Authorities" },
  { product: "Manage", page: "Activity", url: /\/manage\/activity$/, heading: "Activity" },
  { product: "Audit", url: /\/audit$/, heading: "Audit" },
  { product: "Audit", page: "Tests", url: /\/audit\/tests$/, heading: "Tests" },
  { product: "Audit", page: "Controls", url: /\/audit\/controls$/, heading: "Controls" },
  { product: "Audit", page: "Evidence", url: /\/audit\/evidence$/, heading: "Evidence" },
  { product: "Audit", page: "Reviews", url: /\/audit\/reviews$/, heading: "Access reviews" },
  { product: "Audit", page: "Audits", url: /\/audit\/audits$/, heading: "Audits" },
]

test("the rail switches product, the sidebar lists its pages, and both mark the current one @desktop", async ({ page }) => {
  test.skip(isMobile(page), "a phone has the tab bar")
  test.slow()
  await page.goto("/overview")
  for (const p of PAGES) {
    await openPage(page, p.product, p.page)
    await expect(page).toHaveURL(p.url)
    await expect(page.getByRole("heading", { level: 1, name: p.heading, exact: true })).toBeVisible()
    await expect(rail(page).getByRole("link", { name: p.product, exact: true })).toHaveAttribute("data-active", "")
    if (p.page)
      await expect(productPages(page, p.product).getByRole("link", { name: new RegExp(`^${p.page}( |$)`) })).toHaveAttribute(
        "data-active",
        ""
      )
    // Only the current product's pages are listed beside the rail.
    for (const [owner, other] of [
      ["Discovery", "Inventory"],
      ["Defence", "Protections"],
      ["Network", "Nodes"],
      ["Manage", "People"],
      ["Audit", "Controls"],
    ])
      if (owner !== p.product) await expect(sidebar(page).getByRole("link", { name: new RegExp(`^${other}`) })).toHaveCount(0)
  }

  // Stack & compliance and Settings sit at the rail's foot.
  for (const [link, url, heading] of [
    ["Stack & compliance", /\/deployment$/, "Stack & compliance"],
    ["Settings", /\/settings$/, "Settings"],
  ] as const) {
    await rail(page).getByRole("link", { name: link, exact: true }).click()
    await expect(page).toHaveURL(url)
    await expect(page.getByRole("heading", { level: 1, name: heading, exact: true })).toBeVisible()
    await expect(rail(page).getByRole("link", { name: link, exact: true })).toHaveAttribute("aria-current", "page")
  }
})

test("every product is whole: each page it lists is its own, and no placeholder is left", async ({ page }) => {
  const products = [
    ["/discover", "Discovery", ["Inventory", "Migration plan", "TLS endpoints", "Reports", "Observers", "PQC Agent"]],
    ["/defence", "Defence", ["Protections & traps", "Defence nodes", /^Intrusion Agent/]],
    ["/network", "Network", [/^Nodes/, "Realms", "Policies", "Temporary access", "Telemetry", "Access", /^Renewals/]],
    ["/data", "Data", ["Buckets", "S3 browser", "Policies & holds", "Activity"]],
    ["/manage", "Manage", ["People", "Service accounts", "Certificates", "Authorities", "Integrations", "Activity"]],
    ["/audit", "Audit", ["Tests", "Controls", "Evidence", "Reviews", "Audits"]],
  ] as const
  for (const [path, product, pages] of products) {
    await page.goto(path)
    await expect(page.getByRole("heading", { level: 1, name: product === "Discovery" ? "Discover" : product, exact: true })).toBeVisible()
    await expect(page.getByText(/arrives with/)).toHaveCount(0)
    await expect(productPages(page, product).getByRole("link")).toHaveText(isMobile(page) ? [...pages] : ["Overview", ...pages])
  }
  for (const [path, heading] of [
    ["/audit/tests", "Tests"],
    ["/audit/controls", "Controls"],
    ["/audit/evidence", "Evidence"],
    ["/audit/reviews", "Access reviews"],
    ["/audit/audits", "Audits"],
  ] as const) {
    await page.goto(path)
    await expect(page.getByRole("heading", { level: 1, name: heading, exact: true })).toBeVisible()
    await expect(page.getByText(/arrives with/)).toHaveCount(0)
  }
})

test("a role sees only the products it may use", async ({ page }) => {
  await asRole(page, "user")
  await page.goto("/overview")
  const products = isMobile(page) ? tabBar(page) : rail(page)
  for (const name of ["Overview", "Defence", "Network", "Data"]) await expect(products.getByRole("link", { name, exact: true })).toBeVisible()
  for (const name of ["Discovery", "Manage", "Audit", "Stack & compliance", "Settings"])
    await expect(products.getByRole("link", { name, exact: true })).toHaveCount(0)

  await asRole(page, "auditor")
  await page.goto("/audit")
  for (const name of ["Audit", "Discovery", "Defence", "Network", "Data", "Manage"])
    await expect(products.getByRole("link", { name, exact: true })).toBeVisible()
  for (const name of ["Overview", "Stack & compliance", "Settings"])
    await expect(products.getByRole("link", { name, exact: true })).toHaveCount(0)

  await asRole(page, "manager")
  await page.goto("/overview")
  const managerExpected = isMobile(page)
    ? ["Discovery", "Defence", "Network", "Data", "Manage", "Audit"]
    : ["Overview", "Discovery", "Defence", "Network", "Data", "Manage", "Audit"]
  for (const name of managerExpected)
    await expect(products.getByRole("link", { name, exact: true })).toBeVisible()
  for (const name of ["Stack & compliance", "Settings"])
    await expect(products.getByRole("link", { name, exact: true })).toHaveCount(0)
})

test("the sidebar counts what needs attention", async ({ page }) => {
  await page.goto("/network")
  const pages = productPages(page, "Network")
  await expect(pages.locator("li", { hasText: "Nodes" }).getByText("3 expiring")).toBeAttached()
  await expect(pages.locator("li", { hasText: "Renewals" }).getByText("4 refused")).toBeAttached()
})

test("the breadcrumb leads back from an audit", async ({ page }) => {
  await page.goto("/audit/audits/5f1c0a2e-0000-4000-8000-00000000c001")
  const crumbs = page.getByRole("navigation", { name: "breadcrumb" })
  await expect(crumbs.getByText("SOC 2 Type II · FY2026", { exact: true })).toHaveAttribute("aria-current", "page")
  await crumbs.getByRole("link", { name: "Audits", exact: true }).click()
  await expect(page).toHaveURL(/\/audit\/audits$/)
  await crumbs.getByRole("link", { name: "Audit", exact: true }).click()
  await expect(page).toHaveURL(/\/audit$/)
})

test("the breadcrumb leads back from an overlay realm", async ({ page }) => {
  await page.goto("/network/realms/field")
  const crumbs = page.getByRole("navigation", { name: "breadcrumb" })
  await expect(crumbs.getByText("field", { exact: true })).toHaveAttribute("aria-current", "page")
  await crumbs.getByRole("link", { name: "Realms" }).click()
  await expect(page).toHaveURL(/\/network\/realms$/)
  await crumbs.getByRole("link", { name: "Network" }).click()
  await expect(page).toHaveURL(/\/network$/)
})

test("the sidebar collapses to the rail, with tooltips, by button and by Ctrl+B @desktop", async ({ page }) => {
  test.skip(isMobile(page), "a phone has no pinned sidebar")
  await page.goto("/network")
  const wrapper = page.locator("[data-slot=sidebar][data-state]")
  await expect(wrapper).toHaveAttribute("data-state", "expanded")

  await page.locator("[data-slot=sidebar-trigger]").click()
  await expect(wrapper).toHaveAttribute("data-state", "collapsed")
  await expect(productPages(page, "Network")).toBeHidden()
  await rail(page).getByRole("link", { name: "Network", exact: true }).hover()
  await expect(page.locator("[data-slot=tooltip-content]", { hasText: "Network" })).toBeVisible()

  await page.keyboard.press("Control+b")
  await expect(wrapper).toHaveAttribute("data-state", "expanded")
  await expect(productPages(page, "Network")).toBeVisible()
})

test("the user menu names the one effective role, how long it waits idle, and signs out", async ({ page }) => {
  await page.goto("/overview")
  const menu = await accountMenu(page)
  await expect(menu.getByText("r.okafor · Admin")).toBeVisible()
  await expect(menu.getByText("Idle timeout 15 min · Keycloak")).toBeVisible()
  // The roles are cumulative, so the ones beneath it are not listed.
  await expect(menu.getByText("guardian-auditor")).toHaveCount(0)

  const account = menu.getByRole("menuitem", { name: "Keycloak account" })
  await expect(account).toHaveAttribute("target", "_blank")
  await expect(account).toHaveAttribute("rel", /noreferrer/)

  // It leaves before it forgets: nothing asks the API anything on the way out.
  const asked: string[] = []
  page.on("request", (r) => {
    if (r.url().includes("/api/guardian/")) asked.push(r.url())
  })
  await menu.getByRole("menuitem", { name: "Sign out" }).click()
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole("heading", { level: 1, name: "Sign in", exact: true })).toBeVisible()
  expect(asked).toEqual([])
})

test("Ctrl+K jumps to a page, a node or an action from anywhere", async ({ page }) => {
  await page.goto("/overview")
  // The shortcut is heard once the console is up.
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible()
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
  await expect(page).toHaveURL(/\/overview$/)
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
  await expect(page).toHaveURL(/\/network\/renewals$/)

  // An action opens the flow its page opens; nothing matched says so.
  await page.keyboard.press("Control+k")
  await search.fill("zzz")
  await expect(palette.getByRole("status")).toContainText("No results for “zzz”")
  await expect(palette.getByRole("status")).toContainText("Search by name, address, range or realm.")
  await search.fill("commission")
  await search.press("Enter")
  await expect(dialog(page, /Commission/)).toBeVisible()
})

test("the jump list offers only what the role may do, and every product's pages and records", async ({ page }) => {
  await page.goto("/overview")
  await page.getByRole("button", { name: "Search or jump to" }).click()
  const palette = dialog(page, "Search or jump to")
  // An admin of a standalone guardian: every action, every product and page.
  for (const name of ["Commission node", "New sub-realm", "Create account", "Discovery", "Audit", "Nodes", "People"])
    await expect(palette.getByRole("option", { name, exact: true })).toBeVisible()
  // Discover's pages and Protect's are all real now: each is listed.
  await palette.getByRole("combobox").fill("migration")
  await expect(palette.getByRole("option", { name: "Migration plan", exact: true })).toBeVisible()
  await palette.getByRole("combobox").fill("access")
  await expect(palette.getByRole("option", { name: "Access", exact: true })).toBeVisible()
  // A person opens their page, and Manage's pages are all there.
  await palette.getByRole("combobox").fill("authorities")
  await expect(palette.getByRole("option", { name: "Authorities", exact: true })).toBeVisible()
  await palette.getByRole("combobox").fill("hale")
  await expect(palette.getByRole("option", { name: /^Morgan Hale/ })).toBeVisible()
  // Audit's pages, its audits and its actions are all there too.
  await palette.getByRole("combobox").fill("evidence")
  await expect(palette.getByRole("option", { name: "Evidence", exact: true })).toBeVisible()
  await expect(palette.getByRole("option", { name: "Build evidence pack", exact: true })).toBeVisible()
  await palette.getByRole("combobox").fill("review")
  await expect(palette.getByRole("option", { name: "Reviews", exact: true })).toBeVisible()
  await expect(palette.getByRole("option", { name: "Start access review", exact: true })).toBeVisible()
  // Discover's readiness report, over the realm in scope.
  await palette.getByRole("combobox").fill("readiness")
  await expect(palette.getByRole("option", { name: /^Readiness report/ })).toBeVisible()
  await palette.getByRole("combobox").fill("soc 2")
  await palette.getByRole("option", { name: /^SOC 2 Type II · FY2026/ }).click()
  await expect(page).toHaveURL(/\/audit\/audits\/5f1c0a2e-0000-4000-8000-00000000c001$/)

  // An auditor builds packs, and starts and opens nothing.
  await asRole(page, "auditor")
  await page.reload()
  await page.getByRole("button", { name: "Search or jump to" }).click()
  await expect(palette.getByRole("option", { name: "Build evidence pack", exact: true })).toBeVisible()
  for (const name of ["Start access review", "Create audit", "Create account"])
    await expect(palette.getByRole("option", { name, exact: true })).toHaveCount(0)
  // The report is an auditor's to open, over the scope the top bar holds.
  await palette.getByRole("combobox").fill("readiness")
  await palette.getByRole("option", { name: /^Readiness report/ }).click()
  await expect(page).toHaveURL(/\/discover\/reports\/readiness\?realm=all$/)
  await expect(page.getByRole("article", { name: "Readiness report" })).toBeVisible()

  // A user's lists none.
  await asRole(page, "user")
  await page.goto("/overview")
  await page.getByRole("button", { name: "Search or jump to" }).click()
  await palette.getByRole("combobox").fill("readiness")
  await expect(palette.getByRole("option", { name: /^Readiness report/ })).toHaveCount(0)
})

test("a phone moves between products with the tab bar, and a product's overview lists its pages", async ({ page }) => {
  test.skip(!isMobile(page), "the tab bar is a phone's")
  await page.goto("/overview")
  const tabs = tabBar(page)
  await expect(tabs.getByRole("link")).toHaveText(["Discovery", "Defence", "Network", "Data", "Manage", "Audit"])
  await expect(tabs.locator("[aria-current]")).toHaveCount(0)

  await tabs.getByRole("link", { name: "Network" }).click()
  await expect(page).toHaveURL(/\/network$/)
  await expect(tabs.getByRole("link", { name: "Network" })).toHaveAttribute("aria-current", "page")
  await productPages(page, "Network").getByRole("link", { name: /^Nodes 3 expiring$/ }).click()
  await expect(page).toHaveURL(/\/network\/nodes$/)
  await expect(tabs.getByRole("link", { name: "Network" })).toHaveAttribute("aria-current", "true")

  await page.goto("/network/realms/office")
  await expect(tabs.getByRole("link", { name: "Network" })).toHaveAttribute("aria-current", "true")

  // The account menu in the header holds what the rail's foot holds on a wide screen.
  const menu = await accountMenu(page)
  await menu.getByRole("menuitem", { name: "Settings" }).click()
  await expect(page).toHaveURL(/\/settings$/)
  await expect(tabs.locator("[aria-current]")).toHaveCount(0)
})

test("a wide screen has no tab bar @desktop", async ({ page }) => {
  test.skip(isMobile(page), "a phone has one")
  await page.goto("/overview")
  await expect(tabBar(page)).toBeHidden()
})

test.describe("theme", () => {
  test("the account menu switches to dark, and it is remembered", async ({ page }) => {
    await page.goto("/overview")
    const html = page.locator("html")
    await expect(html).not.toHaveClass(/\bdark\b/)
    await (await accountMenu(page)).getByRole("menuitem", { name: "Dark mode" }).click()
    await expect(html).toHaveClass(/\bdark\b/)
    await page.reload()
    await expect(html).toHaveClass(/\bdark\b/)
    await (await accountMenu(page)).getByRole("menuitem", { name: "Light mode" }).click()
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
