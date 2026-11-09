import { asRole, expect, isMobile, nodeSheet, test } from "./fixtures"

/** A realm's telemetry: what each machine reports now, its last hour, and its largest flows. */
test.beforeEach(async ({ page }) => {
  await page.goto("/protect/telemetry")
})

/** The rows of each machine's readings, apart from the flows table below them. */
const machines = (page: import("@playwright/test").Page) =>
  page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: /^Current readings/ }) }).locator("tbody tr")

const flows = (page: import("@playwright/test").Page) =>
  page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: /^Largest flows/ }) })

test("opens on the guardian realm, its figures and its last hour", async ({ page }) => {
  // The top bar's scope is every realm: Telemetry reads one, the guardian realm, and its line says which.
  await expect(page.getByRole("combobox", { name: /^Realm/ })).toHaveValue("all")
  await expect(page.getByText("Current readings and the last hour for nodes in guardian realm.")).toBeVisible()
  await expect(page.getByRole("region", { name: "guardian realm now" })).toContainText("3of 3")
  await expect(page.getByText("In-band running")).toBeVisible()
  // The realm's last hour from Prometheus: connections, and relay circuits dashed.
  await expect(page.locator("[data-slot=chart] .recharts-line")).toHaveCount(2)
  // Each genesis node is reached directly, and carries the realm's relay circuits.
  for (const n of ["genesis-1", "genesis-2", "genesis-3"]) await expect(machines(page).filter({ hasText: n })).toContainText("Public address")
  const relays = page.getByRole("list", { name: "Relay circuits per node" })
  await expect(relays.getByRole("listitem")).toHaveCount(3)
})

test("switching realm re-joins what its machines report, and the address keeps it", async ({ page }) => {
  await page.getByRole("combobox", { name: /^Realm/ }).selectOption("office")
  await expect(page).toHaveURL(/\/protect\/telemetry\?realm=office$/)
  await expect(page.getByRole("region", { name: "office now" })).toContainText("5of 6")
  await expect(page.getByRole("heading", { level: 1, name: "Telemetry" })).toBeVisible()
  await expect(page.getByText("Current readings and the last hour for nodes in office.")).toBeVisible()
  // Nothing in office relays: the list of who carries circuits is not drawn.
  await expect(page.getByRole("list", { name: "Relay circuits per node" })).toHaveCount(0)
})

test("each machine's gauges, and a silent one as silent", async ({ page }) => {
  await page.getByRole("combobox", { name: /^Realm/ }).selectOption("office")
  const rows = machines(page)
  await expect(rows).toHaveCount(6)
  const silent = rows.filter({ hasText: "ws-ops-03" })
  await expect(silent).toContainText("Not reporting")
  await expect(silent).toContainText("None")
  await expect(silent).not.toContainText("1380")
  // Read in-band by the realm's admin node, with its uptime beside it.
  await expect(rows.filter({ hasText: "gateway-1" })).toContainText("in-band")
  await page.getByRole("tablist", { name: "Filter by reporting" }).getByRole("tab", { name: /^Not reporting/ }).click()
  await expect(rows).toHaveCount(1)
  await page.getByRole("tablist", { name: "Filter by reporting" }).getByRole("tab", { name: /^All/ }).click()
  await page.getByRole("button", { name: /^Open gateway-1/ }).click()
  await expect(nodeSheet(page, "gateway-1")).toBeVisible()
})

test("the realm's largest flows, over a window and a count both in the address @desktop", async ({ page }) => {
  await page.getByRole("combobox", { name: /^Realm/ }).selectOption("office")
  const card = flows(page)
  const rows = card.locator("tbody tr")
  await expect(rows.first()).toBeVisible()
  await expect(card).toContainText(/in the largest 25 flows/)
  // Largest first, both ways summed.
  const first = await rows.first().locator("td").last().textContent()
  expect(first).toMatch(/MiB|GiB|KiB/)
  await expect(page.getByText("Showing 1–10 of 25")).toBeVisible()

  const [asked] = await Promise.all([
    page.waitForRequest((r) => r.url().includes("/realms/office/flows?window=24h&top=10")),
    (async () => {
      await card.getByRole("tab", { name: "24h" }).click()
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
