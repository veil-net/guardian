import type { Page } from "@playwright/test"

import { FIXTURE_NOW } from "@/lib/guardian/format"

import { expect, nodeSheet, test } from "./fixtures"

/**
 * A machine's Now, from whichever source the API counts (#70): the admin
 * node's in-band answer while it is fresh, the machine's own OTLP export
 * otherwise, and "No response" only when neither has heard from it. Each
 * case lays its answers over the fixtures' before the page loads, at times
 * on the fixtures' clock.
 */

const at = (secondsAgo: number) => new Date(FIXTURE_NOW - secondsAgo * 1000).toISOString()

const WITHHELD = { state: "withheld", reason: "this guardian's delegation does not grant telemetry" }

/**
 * genesis-1 as the realm's telemetry says the API merged it: reporting over
 * OTLP, last exported 20 s ago. Its in-band read: `realm`'s state, the last request 28 s ago and why
 * it failed when the realm asks, and an answer `lastAnswer` seconds old.
 */
async function sources(
  page: Page,
  {
    realm = { state: "running", reason: null },
    failure = realm.state === "running" ? "no route from the admin node" : null,
    lastAnswer,
  }: { realm?: { state: string; reason: string | null }; failure?: string | null; lastAnswer?: number } = {}
) {
  // An order that was answered was asked at the answer's own instant.
  const askedAt = realm.state !== "running" ? null : !failure && lastAnswer !== undefined ? at(lastAnswer) : at(28)
  await page.route("**/api/guardian/realms/g/nodes/n-genesis-1/in-band", async (route) => {
    const answer =
      lastAnswer === undefined
        ? null
        : { ...((await (await route.fetch()).json()) as { answer: object }).answer, at: at(lastAnswer) }
    await route.fulfill({ json: { inBand: realm, askedAt, failure, answer } })
  })
  await page.route("**/api/guardian/realms/g/telemetry", async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as {
      inBand: unknown
      nodes: { node: { id: string }; telemetry: Record<string, unknown> }[]
    }
    body.inBand = realm
    for (const x of body.nodes) {
      if (x.node.id !== "n-genesis-1") continue
      Object.assign(x.telemetry, {
        source: "otlp",
        lastSeen: at(20),
        otlpLastSeen: at(20),
        uptimeSeconds: null,
        connections: 7,
        inBand: { askedAt, failure },
      })
    }
    await route.fulfill({ response, json: body })
  })
}

async function openNow(page: Page, path = "/protect/telemetry", name = "genesis-1") {
  await page.goto(path)
  await page.getByRole("button", { name: `Open ${name}` }).click()
  const sheet = nodeSheet(page, name)
  await sheet.getByRole("tab", { name: "Telemetry" }).click()
  return sheet.getByRole("region", { name: "Now" })
}

test("shows the OTLP figures, not No response, when only the node's OTLP export is heard", async ({ page }) => {
  await sources(page)
  const now = await openNow(page)
  await expect(now.getByText(/^OTLP · exported 20s ago/)).toBeVisible()
  await expect(now.getByText("No response")).toHaveCount(0)
  // The in-band failure stays in view, as a note beside the figures.
  await expect(now).toContainText("In-band: last request 28s ago: no route from the admin node.")
  const connectivity = now.getByRole("region", { name: "Connectivity" })
  await expect(connectivity.getByText("Connections", { exact: true })).toBeVisible()
  await expect(connectivity.getByText("7", { exact: true })).toBeVisible()
  // OTLP carries no uptime: no tile claims one.
  await expect(now.getByText("Uptime", { exact: true })).toHaveCount(0)
})

test("shows the OTLP figures over an in-band answer too old to count", async ({ page }) => {
  await sources(page, { lastAnswer: 600 })
  const now = await openNow(page)
  await expect(now.getByText(/^OTLP · exported 20s ago/)).toBeVisible()
  await expect(now.getByText(/^In-band · answered/)).toHaveCount(0)
  await expect(now).toContainText("no route from the admin node. Last answered 10m ago.")
  await expect(now.getByRole("region", { name: "Connectivity" }).getByText("7", { exact: true })).toBeVisible()
})

test("shows the OTLP figures when the realm's admin node may not ask", async ({ page }) => {
  await sources(page, { realm: WITHHELD, lastAnswer: 600 })
  const now = await openNow(page)
  await expect(now.getByText(/^OTLP · exported 20s ago/)).toBeVisible()
  await expect(now.getByText("No admin node", { exact: true })).toHaveCount(0)
  await expect(now).toContainText(
    "In-band: this guardian's delegation does not grant telemetry. Last answered 10m ago."
  )
})

test("keeps an answer to the latest order, whatever the realm's read said a moment before", async ({ page }) => {
  await sources(page, { failure: null, lastAnswer: 3 })
  const now = await openNow(page)
  await expect(now.getByText(/^In-band · answered 3s ago/)).toBeVisible()
  await expect(now.getByText(/^OTLP · exported/)).toHaveCount(0)
})

test("says No response only when neither path has heard from the node", async ({ page }) => {
  // On both trees: ws-ops-03 has gone quiet on both paths.
  const now = await openNow(page, "/protect/telemetry?realm=office", "ws-ops-03")
  await expect(now.getByText("No response", { exact: true })).toBeVisible()
  await expect(now).toContainText("no route from the admin node")
  await expect(now).toContainText("Figures appear here once ws-ops-03 answers or its OTLP export arrives.")
})

test("promises no OTLP figures where no metrics store would hold them", async ({ page }) => {
  await page.route("**/api/guardian/realms/office/telemetry", async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...((await response.json()) as object), prometheus: "none" } })
  })
  const now = await openNow(page, "/protect/telemetry?realm=office", "ws-ops-03")
  await expect(now.getByText("No response", { exact: true })).toBeVisible()
  await expect(now).toContainText("Figures appear here once ws-ops-03 answers.")
  await expect(now).not.toContainText("OTLP export arrives")
})
