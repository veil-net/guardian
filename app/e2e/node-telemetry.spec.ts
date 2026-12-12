import type { Page } from "@playwright/test"

import { expect, nodeSheet, test } from "./fixtures"

/**
 * A machine's sheet: its name and state always in view, then its tabs, each
 * scrolling on its own — its credential and facts, its telemetry now as gauges
 * and over time as line charts, and its flows with their filters. Opened from
 * the Telemetry page.
 */
test.beforeEach(async ({ page }) => {
  await page.goto("/protect/telemetry")
  await page.getByRole("button", { name: "Open genesis-1" }).click()
})

test("shows the machine's facts, then its telemetry as gauges", async ({ page }) => {
  const sheet = nodeSheet(page, "genesis-1")
  await expect(sheet.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true")
  const facts = sheet.getByRole("region", { name: "genesis-1 details" })
  // Its credential first, then who owns it and where it sits, then what it was commissioned as.
  await expect(facts.getByRole("heading", { level: 3 })).toHaveText(["Credential", "Owner and placement", "Details"])
  await expect(facts).toContainText("AnchorID")
  await expect(facts).toContainText("days left · not after")
  await expect(sheet).toContainText("public address · last seen")

  await sheet.getByRole("tab", { name: "Telemetry" }).click()
  await expect(sheet.getByRole("tab", { name: "Telemetry" })).toHaveAttribute("aria-selected", "true")
  await expect(sheet.getByText(/^In-band · answered/)).toBeVisible()
  // Grouped, and counters said to run from the anchor's start.
  const traffic = sheet.getByRole("region", { name: "Traffic" })
  await expect(traffic.getByText("Frames sent")).toBeVisible()
  await expect(sheet.getByText("Since the node started").first()).toBeVisible()
  // Latency as a mean with its spread, and a labelled counter with its reasons.
  await expect(sheet.getByText(/^Mean of \d+ · /).first()).toBeVisible()
  await expect(sheet.getByRole("region", { name: "Drops & errors" }).getByRole("listitem").first()).toBeVisible()
  // No tile is a fraction of another: anchor counts a punch success at both
  // ends and an attempt only where it started, so one is not out of the other.
  await expect(sheet.getByText("Punch successes", { exact: true })).toBeVisible()
  await expect(sheet.getByRole("progressbar")).toHaveCount(0)
})

test("follows the gauges with the OTLP history, one measure per chart, over a chosen range", async ({ page }) => {
  const sheet = nodeSheet(page, "genesis-1")
  await sheet.getByRole("tab", { name: "Telemetry" }).click()
  await sheet.getByRole("button", { name: "History" }).click()
  const history = sheet.getByRole("region", { name: "History" })
  await expect(history.getByRole("heading", { name: "History" })).toBeInViewport()
  await expect(history.locator(".recharts-line").first()).toBeVisible()
  // The tab scrolled; the machine's name and its tabs above it did not.
  await expect(sheet.getByRole("heading", { name: "genesis-1", exact: true })).toBeInViewport()
  await expect(sheet.getByRole("tab", { name: "Telemetry" })).toBeInViewport()
  // A metric with nothing in the range is named, not drawn.
  await expect(history.getByText(/No data in this range: Peers isolated/)).toBeVisible()

  await history.getByRole("tab", { name: "24h" }).click()
  await expect(history.getByText("Messages", { exact: true })).toBeVisible()
})

test("filters and sorts its flows", async ({ page }) => {
  const sheet = nodeSheet(page, "genesis-1")
  await sheet.getByRole("tab", { name: "Flows" }).click()
  const rows = sheet.getByRole("region", { name: "Flows" }).locator("tbody tr")
  // Read from Prometheus when the tab opens: count once the rows are in.
  await expect(rows.first()).toBeVisible()
  const all = await rows.count()
  expect(all).toBeGreaterThan(2)
  // ICMPv6 carries its message in the port: 32768 is an echo request.
  await expect(rows.filter({ hasText: "icmpv6" }).first()).toContainText("echo request")

  // By protocol: only that protocol is left, and the count says how many.
  await sheet.getByRole("tab", { name: /^icmpv6/ }).click()
  await expect(rows.filter({ hasNotText: "icmpv6" })).toHaveCount(0)
  await expect(rows.first()).toBeVisible()

  // By peer and by text, together; then cleared.
  await sheet.getByRole("tab", { name: /^All/ }).click()
  const peers = sheet.getByRole("combobox", { name: "Filter flows by peer" })
  await peers.selectOption((await peers.locator("option", { hasText: /^genesis-2 / }).getAttribute("value"))!)
  await expect(rows.filter({ hasNotText: "genesis-2" })).toHaveCount(0)
  await sheet.getByRole("searchbox", { name: "Search flows" }).fill("port 443")
  await expect(rows.filter({ hasNotText: "port 443" })).toHaveCount(0)
  await sheet.getByRole("searchbox", { name: "Search flows" }).fill("no such flow")
  await expect(sheet.getByText("No flow matches these filters.")).toBeVisible()
  await sheet.getByRole("button", { name: "Clear filters" }).first().click()
  await expect(rows).toHaveCount(all)

  // Sorted by what it received, smallest first on the second press.
  const received = sheet.getByRole("columnheader", { name: "Received" })
  await received.getByRole("button").click()
  await expect(received).toHaveAttribute("aria-sort", "descending")
  await received.getByRole("button").click()
  await expect(received).toHaveAttribute("aria-sort", "ascending")

  await expect(sheet.getByText("Relayed traffic")).toBeVisible()
})

test("its access and the record of it, and its renewals, each on a tab", async ({ page }) => {
  await page.goto("/protect/telemetry?realm=field")
  await page.getByRole("button", { name: "Open rugged-04" }).click()
  const sheet = nodeSheet(page, "rugged-04")
  await sheet.getByRole("tab", { name: "Access" }).click()
  await expect(sheet.getByRole("definition").filter({ hasText: "Not blocked" })).toBeVisible()
  await expect(sheet).toContainText("No control actions recorded for rugged-04.")
  await sheet.getByRole("tab", { name: "Renewals" }).click()
  await expect(sheet).toContainText("Last renewal")
  await expect(sheet.locator("tbody tr").first()).toContainText("Renewed · 90 days")
})

test("its renewals are its own whole record, not its latest attempt alone", async ({ page }) => {
  await page.goto("/protect/telemetry")
  await page.getByRole("button", { name: "Open genesis-1" }).click()
  const sheet = nodeSheet(page, "genesis-1")
  await sheet.getByRole("tab", { name: "Renewals" }).click()
  // Renewed every thirty days since it was commissioned in June: four, all on one page.
  await expect(sheet.locator("tbody tr")).toHaveCount(4)
  await expect(sheet.getByRole("button", { name: "Load older" })).toHaveCount(0)
})

/**
 * A node the admin node cannot reach in-band, whose OTLP export still lands
 * (#70): the realm's telemetry says so, as the API merges it (`source: "otlp"`),
 * and its in-band read has no answer. `inBand` is the in-band read's own state.
 */
async function otlpOnly(
  page: Page,
  {
    inBand = { state: "running", reason: null },
    lastAnswer = false,
  }: { inBand?: { state: string; reason: string | null }; lastAnswer?: boolean } = {}
) {
  const askedAt = new Date(Date.now() - 28_000).toISOString()
  const failure = inBand.state === "running" ? "no route from the admin node" : null
  await page.route("**/api/guardian/realms/g/nodes/n-genesis-1/in-band", async (route) => {
    // An answer from before the route was lost, kept by the API but too old to count.
    const answer = lastAnswer
      ? { ...((await (await route.fetch()).json()) as { answer: object }).answer, at: new Date(Date.now() - 600_000).toISOString() }
      : null
    await route.fulfill({ json: { inBand, askedAt: failure ? askedAt : null, failure, answer } })
  })
  await page.route("**/api/guardian/realms/g/telemetry", async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as { nodes: { node: { id: string }; telemetry: Record<string, unknown> }[] }
    for (const x of body.nodes) {
      if (x.node.id !== "n-genesis-1") continue
      const lastSeen = new Date(Date.now() - 20_000).toISOString()
      Object.assign(x.telemetry, {
        source: "otlp",
        lastSeen,
        otlpLastSeen: lastSeen,
        uptimeSeconds: null,
        connections: 7,
        inBand: { askedAt: failure ? askedAt : null, failure },
      })
    }
    await route.fulfill({ response, json: body })
  })
}

test("shows the OTLP figures, not No response, when only the node's OTLP export is heard", async ({ page }) => {
  await otlpOnly(page)
  await page.goto("/protect/telemetry")
  await page.getByRole("button", { name: "Open genesis-1" }).click()
  const sheet = nodeSheet(page, "genesis-1")
  await sheet.getByRole("tab", { name: "Telemetry" }).click()
  const now = sheet.getByRole("region", { name: "Now" })
  await expect(now.getByText(/^OTLP · exported \d+s ago/)).toBeVisible()
  await expect(now.getByText("No response")).toHaveCount(0)
  // The in-band failure stays in view, as a note beside the figures.
  await expect(now).toContainText("In-band: last request")
  await expect(now).toContainText("no route from the admin node")
  const connectivity = now.getByRole("region", { name: "Connectivity" })
  await expect(connectivity.getByText("Connections", { exact: true })).toBeVisible()
  await expect(connectivity.getByText("7", { exact: true })).toBeVisible()
})

test("shows the OTLP figures when the realm has no admin node to ask", async ({ page }) => {
  await otlpOnly(page, { inBand: { state: "withheld", reason: "the realm's credential is not held here" } })
  await page.goto("/protect/telemetry")
  await page.getByRole("button", { name: "Open genesis-1" }).click()
  const sheet = nodeSheet(page, "genesis-1")
  await sheet.getByRole("tab", { name: "Telemetry" }).click()
  const now = sheet.getByRole("region", { name: "Now" })
  await expect(now.getByText(/^OTLP · exported \d+s ago/)).toBeVisible()
  await expect(now.getByText("No admin node", { exact: true })).toHaveCount(0)
  await expect(now).toContainText("no admin node in this realm: the realm's credential is not held here")
})

test("shows the OTLP figures over an in-band answer too old to count", async ({ page }) => {
  await otlpOnly(page, { lastAnswer: true })
  await page.goto("/protect/telemetry")
  await page.getByRole("button", { name: "Open genesis-1" }).click()
  const sheet = nodeSheet(page, "genesis-1")
  await sheet.getByRole("tab", { name: "Telemetry" }).click()
  const now = sheet.getByRole("region", { name: "Now" })
  await expect(now.getByText(/^OTLP · exported \d+s ago/)).toBeVisible()
  await expect(now.getByText(/^In-band · answered/)).toHaveCount(0)
  await expect(now).toContainText("no route from the admin node")
  await expect(now.getByRole("region", { name: "Connectivity" }).getByText("7", { exact: true })).toBeVisible()
})

test("says No response only when neither path has heard from the node", async ({ page }) => {
  await page.goto("/protect/telemetry?realm=office")
  await page.getByRole("button", { name: "Open ws-ops-03" }).click()
  const sheet = nodeSheet(page, "ws-ops-03")
  await sheet.getByRole("tab", { name: "Telemetry" }).click()
  const now = sheet.getByRole("region", { name: "Now" })
  await expect(now.getByText("No response", { exact: true })).toBeVisible()
  await expect(now).toContainText("no route from the admin node")
})
