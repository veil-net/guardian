import { asRole, chooseRealm, expect, expectScope, isMobile, nodeSheet, test } from "./fixtures"

/** A realm's telemetry: what each machine reports now and its line over the window, and its largest flows. */
test.beforeEach(async ({ page }) => {
  await page.goto("/protect/telemetry")
})

/** The rows of each machine's readings, apart from the flows table below them. */
const machines = (page: import("@playwright/test").Page) =>
  page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: /^Current readings/ }) }).locator("tbody tr")

const flows = (page: import("@playwright/test").Page) =>
  page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: /^Largest flows/ }) })

test("opens on the guardian realm, its figures, and each node's line over the window", async ({ page }) => {
  // The top bar's scope is every realm: Telemetry reads one, the guardian realm, and its line says which.
  await expectScope(page, "all")
  await expect(page.getByText("Readings now, and traffic over the window, for nodes in guardian realm.")).toBeVisible()
  const now = page.getByRole("region", { name: "guardian realm now" })
  await expect(now).toContainText("3of 3 nodes")
  await expect(now.getByRole("group", { name: "Reachability" })).toContainText("3of 3 reached directly")
  await expect(page.getByText("In-band from the guardian realm admin node · metrics store up")).toBeVisible()
  // The realm's last hour from Prometheus, as the connections tile's line.
  await expect(now.getByRole("img", { name: /^Connections in guardian realm over the last hour/ })).toBeVisible()
  // Each genesis node is reached directly, and carries the realm's relay circuits.
  for (const n of ["genesis-1", "genesis-2", "genesis-3"]) {
    const row = machines(page).filter({ hasText: n })
    await expect(row).toContainText("Public address")
    await expect(row.locator("td").nth(8)).not.toHaveText("0")
  }
  // Each one's connections over the window, from its own history.
  if (!isMobile(page)) await expect(page.getByRole("img", { name: /^genesis-1 connections over the last hour/ })).toBeVisible()
})

test("switching realm re-joins what its machines report, and the address keeps it", async ({ page }) => {
  await chooseRealm(page, "office")
  await expect(page).toHaveURL(/\/protect\/telemetry\?realm=office$/)
  await expect(page.getByRole("region", { name: "office now" })).toContainText("5of 6")
  await expect(page.getByRole("heading", { level: 1, name: "Telemetry" })).toBeVisible()
  await expect(page.getByText("Readings now, and traffic over the window, for nodes in office.")).toBeVisible()
  // Nothing in office relays; one node behind a symmetric NAT is relayed.
  await expect(page.getByRole("region", { name: "office now" }).getByRole("group", { name: "Connections" })).toContainText("0relay circuits")
  await expect(page.getByRole("region", { name: "office now" }).getByRole("group", { name: "Reachability" })).toContainText("1symmetric NAT, relayed")
})

test("each machine's gauges, and a silent one as silent", async ({ page }) => {
  await chooseRealm(page, "office")
  const rows = machines(page)
  await expect(rows).toHaveCount(6)
  const silent = rows.filter({ hasText: "ws-ops-03" })
  await expect(silent).toContainText("Not reporting")
  await expect(silent).toContainText("No reading")
  await expect(silent).toContainText("No data")
  await expect(silent).not.toContainText("1380")
  // Read in-band by the realm's admin node, with its uptime beside it.
  await expect(rows.filter({ hasText: "gateway-1" })).toContainText("in-band")
  await page.getByRole("tablist", { name: "Filter by reporting" }).getByRole("tab", { name: /^Not reporting/ }).click()
  await expect(rows).toHaveCount(1)
  await page.getByRole("tablist", { name: "Filter by reporting" }).getByRole("tab", { name: /^All/ }).click()
  await page.getByRole("button", { name: /^Open gateway-1/ }).click()
  await expect(nodeSheet(page, "gateway-1")).toBeVisible()
})

test("a phone that is away is counted apart from the nodes not reporting, and filtered as on Nodes", async ({ page }) => {
  await chooseRealm(page, "field")
  // Six nodes in service, the phone among them: four report, rugged-04 does not, and phone-ana is away.
  const reporting = page.getByRole("region", { name: "field now" }).getByRole("group", { name: "Reporting", exact: true })
  await expect(reporting).toContainText("4of 6 nodes")
  await expect(reporting.getByRole("img")).toHaveAccessibleName("4 reporting, 1 not reporting, 1 away")
  await expect(reporting.getByRole("listitem")).toHaveText(["4reporting", "1not reporting", "1away"])

  const rows = machines(page)
  await expect(rows).toHaveCount(6)
  const phone = rows.filter({ hasText: "phone-ana" })
  await expect(phone).toContainText("Away")
  await expect(phone).toContainText("No reading")
  await expect(phone).not.toContainText("Not reporting")

  const filter = page.getByRole("tablist", { name: "Filter by reporting" })
  await filter.getByRole("tab", { name: "Not reporting 1" }).click()
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText("rugged-04")
  await filter.getByRole("tab", { name: "Away 1" }).click()
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText("phone-ana")

  // A realm with no phone has no such choice, and reads as it always has.
  await filter.getByRole("tab", { name: /^All/ }).click()
  await chooseRealm(page, "office")
  await expect(page.getByRole("region", { name: "office now" }).getByRole("group", { name: "Reporting", exact: true }).getByRole("listitem")).toHaveText([
    "5reporting",
    "1not reporting",
  ])
  await expect(filter.getByRole("tab", { name: /^Away/ })).toHaveCount(0)
})

test("the realm's largest flows, over the page's window and a count both in the address @desktop", async ({ page }) => {
  await chooseRealm(page, "office")
  const card = flows(page)
  const rows = card.locator("tbody tr")
  await expect(rows.first()).toBeVisible()
  await expect(card).toContainText(/in the largest 25 flows · last hour/)
  await expect(rows.first().getByRole("progressbar", { name: "100% of the largest flow" })).toBeVisible()
  // Largest first, both ways summed.
  const first = await rows.first().locator("td").last().textContent()
  expect(first).toMatch(/MiB|GiB|KiB/)
  await expect(page.getByText("Showing 1–10 of 25")).toBeVisible()

  const [asked] = await Promise.all([
    page.waitForRequest((r) => r.url().includes("/realms/office/flows?window=24h&top=10")),
    (async () => {
      await page.getByRole("tablist", { name: "Window" }).getByRole("tab", { name: "24 h" }).click()
      await card.getByRole("combobox", { name: "How many flows" }).selectOption("10")
    })(),
  ])
  expect(asked).toBeTruthy()
  await expect(page).toHaveURL(/realm=office&window=24h&top=10$/)
  await expect(rows).toHaveCount(10)

  await card.getByRole("searchbox", { name: "Search flows" }).fill("no such flow")
  await expect(card.getByText("No flow matches.")).toBeVisible()
  await card.getByRole("button", { name: "Clear filters" }).click()
  await expect(rows).toHaveCount(10)
})

test("a phone lists the largest flows, each with its size", async ({ page }) => {
  await page.goto("/protect/telemetry?realm=office&top=10")
  const list = page.getByRole("list", { name: "Largest flows" })
  // One of the two renders per width: the list on a phone, the table on a wide screen.
  const shown = isMobile(page) ? list.getByRole("listitem") : flows(page).locator("tbody tr")
  await expect(shown).toHaveCount(10)
  await expect(shown.first()).toContainText(/MiB|GiB|KiB/)
})

test("a user reads the realm's telemetry, and never its flows", async ({ page }) => {
  await asRole(page, "user")
  // Leave the admin's page first, so nothing it asked is counted as the user's.
  await page.goto("about:blank")
  const asked: string[] = []
  page.on("request", (r) => asked.push(new URL(r.url()).pathname))
  await page.goto("/protect/telemetry")
  await expect(page.getByRole("region", { name: "guardian realm now" })).toBeVisible()
  await expect(flows(page)).toHaveCount(0)
  expect(asked.filter((p) => p.endsWith("/flows"))).toEqual([])
})
