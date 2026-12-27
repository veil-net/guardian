import { call } from "./support/bff"
import { eventually } from "./support/docker"
import { HOST } from "./support/env"
import { evidence, expect, rail, test } from "./support/fixtures"
import { load } from "./support/state"

/**
 * The PQC inventory, from the real machines' observers. Each machine reaches
 * this stack over TLS of its own — conflux renewing its credential, anchord
 * exporting over OTLP — through caddy at guardian.test:443. Its observer sees
 * those handshakes on the host network and exports them as observed-flow
 * records; the collector hands them to the API, which judges each pair. Both
 * ends are Go, which offers and takes X25519MLKEM768, so the pair is assessed:
 * never "Not assessed".
 */

// Each test builds on the one before: after a failure, the rest are skipped.
test.describe.configure({ mode: "serial" })

interface Pair {
  id: string
  server: string
  port: number
  application: string | null
  risk: string
  source: string
}

test("the machines' own TLS to the stack is listed, and assessed", async ({ as }) => {
  const office = load().realms.office
  const aud = await as("aud")
  const toStack = await eventually(
    `office's TLS to ${HOST}:443 in the inventory, assessed`,
    async () => {
      const { status, body } = await call(aud, "GET", `/realms/${office}/inventory?window=24h&source=all`)
      if (status !== 200) return null
      const pairs = ((body.services ?? []) as Pair[]).filter(
        (s) => s.server === HOST && s.port === 443 && s.source === "interfaces" && s.risk !== "unassessed"
      )
      return pairs.length ? pairs : null
    },
    240_000,
    5_000
  )
  const pair = toStack[0]

  // Discover's overview reads it: office's readiness, and the coverage it was built from.
  await aud.goto(`/discover?realm=${office}&window=24h`)
  const readiness = aud.getByRole("region", { name: "Readiness" })
  await expect(readiness).toContainText(/\d+ of [1-9]\d* cryptographic pairs?/)
  await expect(readiness).toContainText(/of \d+ nodes? reporting/)
  await evidence(aud, "65-discover-overview")

  // The inventory's coverage: office's nodes observe.
  await aud.goto(`/discover/inventory?realm=${office}&window=24h`)
  await expect(aud.getByText(/^[1-9]\d* of \d+ nodes reporting$/)).toBeVisible()
  await evidence(aud, "65-inventory-overview")

  // In the console: the pair, its risk, never "Not assessed".
  await aud.getByRole("searchbox", { name: "Search connections" }).fill(HOST)
  const open = aud.getByRole("button", { name: `Open ${HOST}:443 from ${pair.application ?? "an unidentified application"}`, exact: true })
  await expect(open).toBeVisible()
  const row = aud.locator("table tbody tr").filter({ has: open })
  await expect(row).not.toContainText("Not assessed")
  await evidence(aud, "65-inventory-services")

  await open.click()
  const sheet = aud.getByRole("dialog", { name: `${HOST}:443` })
  await expect(sheet.getByRole("heading", { name: "Observed by" })).toBeVisible()
  await expect(sheet).not.toContainText("Not assessed")
  await expect(sheet.locator("tbody tr").first()).toBeVisible()
  await evidence(aud, "65-inventory-sheet")

  // And the export carries it.
  const csv = await aud.request.get(`/api/guardian/realms/${office}/inventory/csv?window=24h&source=all&policy=nist`)
  expect(csv.status()).toBe(200)
  expect(csv.headers()["content-disposition"]).toMatch(/^attachment; filename=".+"$/)
  expect(await csv.text()).toContain(HOST)
})

test("a user is refused the inventory, and offered no way to it", async ({ as }) => {
  const office = load().realms.office
  const usr = await as("usr")
  expect((await call(usr, "GET", `/realms/${office}/inventory`)).status).toBe(403)
  await usr.goto("/overview")
  // Discover is an auditor's product: a user's rail leaves it out.
  await expect(rail(usr).getByRole("link", { name: "Network", exact: true })).toBeVisible()
  await expect(rail(usr).getByRole("link", { name: "Discovery", exact: true })).toHaveCount(0)
  await usr.goto("/discover/inventory")
  await expect(usr.getByText(/Auditor or Manager role required|Auditor role required/)).toBeVisible()
  await evidence(usr, "65-inventory-as-user")
  await usr.goto("/discover")
  await expect(usr.getByText(/Auditor or Manager role required|Auditor role required/)).toBeVisible()
})
