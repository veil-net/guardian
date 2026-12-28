import { capabilitiesAs, expect, test } from "./fixtures"

/**
 * How the agent's figures and findings are read: what the page asks the API,
 * how often, and what it shows when an answer is partial or fails.
 */

const PORT_SCAN = "office%3A7a1c2a5e-0000-4000-8000-000000000001"

test("reads /findings/summary on /overview when defence capability is enabled", async ({ page }) => {
  await capabilitiesAs(page, { defense: true })
  const summary = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/guardian/findings/summary")
  await page.goto("/overview")
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible()
  expect((await summary).status()).toBe(200)
})

test("skips /findings/summary when defence capability is disabled on the credential", async ({ page }) => {
  await capabilitiesAs(page, { defense: false })
  const summaryRequests: string[] = []
  page.on("request", (req) => {
    if (new URL(req.url()).pathname === "/api/guardian/findings/summary") {
      summaryRequests.push(req.url())
    }
  })
  const guardian = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/guardian/guardian")
  const realms = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/guardian/realms")
  await page.goto("/overview")
  await Promise.all([guardian, realms])
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible()
  expect(summaryRequests).toEqual([])
})

test("a reader whose browser names no zone the API takes reads its summary in UTC", async ({ page }) => {
  // ICU's placeholder on a host with no zone set: the API, and the fixtures, refuse it.
  await page.addInitScript(() => {
    const resolved = Intl.DateTimeFormat.prototype.resolvedOptions
    Intl.DateTimeFormat.prototype.resolvedOptions = function () {
      return { ...resolved.call(this), timeZone: "Etc/Unknown" }
    }
  })
  const answered = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/guardian/findings/summary")
  await page.goto("/defence/agent?tab=findings")
  const answer = await answered
  expect(new URL(answer.url()).searchParams.get("tz")).toBe("UTC")
  expect(answer.status()).toBe(200)
  // Drawn from that answer: the chart, and no error in its place.
  await expect(page.getByText(/^Findings per day · last \d+ days, by severity$/)).toBeVisible()
  await expect(page.getByText("Findings per day could not be loaded")).toHaveCount(0)
})

test.describe("a finding's sheet", () => {
  test("lists the timeline newest first, the reverse of the order the API answers", async ({ page }) => {
    const at = "2026-09-23T05:00:00.123Z"
    await page.route(`**/api/guardian/realms/office/findings/*`, async (route) => {
      const f = await (await route.fetch()).json()
      // Oldest first, as the API answers: the report, then a person's decision. Within one millisecond the API's order
      // is its ids', not the order they were written; the sheet reverses whatever order it is given.
      const timeline = [
        { at, actor: "agent", actorName: "agent-r.okafor", action: "reported", details: { severity: "high" } },
        { at, actor: "person", actorName: "r.okafor", action: "status", details: { to: "acknowledged" } },
      ]
      await route.fulfill({ json: { ...f, timeline, timelineTotal: timeline.length, evidence: [] } })
    })
    await page.goto(`/defence/agent?finding=${PORT_SCAN}`)
    const entries = page.getByRole("list", { name: "Timeline" }).getByRole("listitem")
    await expect(entries).toHaveCount(2)
    await expect(entries.nth(0)).toContainText("Marked it Acknowledged.")
    await expect(entries.nth(1)).toContainText("Reported it, High.")
    await expect(page.getByText("No records cited.")).toBeVisible()
  })

  test("says no records are cited only when it has read the whole timeline", async ({ page }) => {
    await page.route(`**/api/guardian/realms/office/findings/*`, async (route) => {
      const f = await (await route.fetch()).json()
      // The latest 500 of 900 entries, none of them citing records: an older one may have.
      const timeline = Array.from({ length: 500 }, (_, i) => ({
        at: new Date(Date.UTC(2026, 8, 20) + i * 60_000).toISOString(),
        actor: "person",
        actorName: "r.okafor",
        action: "status",
        details: { to: i % 2 ? "acknowledged" : "open" },
      }))
      await route.fulfill({ json: { ...f, timeline, timelineTotal: 900, evidence: [] } })
    })
    await page.goto(`/defence/agent?finding=${PORT_SCAN}`)
    await expect(page.getByText("No records are held with it now.")).toBeVisible()
    await expect(page.getByText("No records cited.")).toHaveCount(0)
    await expect(page.getByText("The records it cited have passed their 90 days.")).toHaveCount(0)
  })
})
