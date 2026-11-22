import { call } from "./support/bff"
import { REALM_PATH_LEN } from "./support/env"
import { evidence, expect, openPage, test } from "./support/fixtures"
import { save } from "./support/state"

/**
 * Two sub-realms, made by an admin in the console, each delegated a pathLen one
 * less than the guardian realm's (REALM_PATH_LEN): `office`, for the machines that serve and use
 * services, and `lab`, which must never exchange data with it.
 */

// Each test builds on the one before: after a failure, the rest are skipped.
test.describe.configure({ mode: "serial" })
const REALMS = [
  { name: "office", cidr: "10.20.0.0/24", description: "Web, database and client machines" },
  { name: "lab", cidr: "10.30.0.0/24", description: "A DNS server and its client, kept apart from office" },
]

test("an admin mints two sub-realms, and the form refuses what the API would", async ({ as }) => {
  const page = await as("sysadmin")
  await openPage(page, "Protect", "Realms")

  await page.getByRole("button", { name: "New sub-realm" }).click()
  const form = page.getByRole("dialog", { name: "New sub-realm" })
  await form.getByLabel("Name", { exact: true }).fill("office")
  await form.getByRole("button", { name: "Next" }).click()
  await form.getByLabel("Address range", { exact: true }).fill("10.20.0.7/24")
  await form.getByRole("button", { name: "Next" }).click()
  await expect(form.getByRole("alert")).toContainText("Host bits are set")
  await page.keyboard.press("Escape")

  for (const r of REALMS) {
    await page.goto("/protect/realms")
    await page.getByRole("button", { name: "New sub-realm" }).click()
    const dialog = page.getByRole("dialog", { name: "New sub-realm" })
    // Name, then range, then the review that creates it.
    await dialog.getByLabel("Name", { exact: true }).fill(r.name)
    await dialog.getByLabel("Description").fill(r.description)
    await dialog.getByRole("button", { name: "Next" }).click()
    await dialog.getByLabel("Address range", { exact: true }).fill(r.cidr)
    await dialog.getByRole("button", { name: "Next" }).click()
    if (r.name === "office") await evidence(page, "11-new-sub-realm")
    await dialog.getByRole("button", { name: "Create sub-realm" }).click()
    await expect(page).toHaveURL(/\/protect\/realms\/[0-9a-f-]{36}$/)
    await expect(page.getByRole("heading", { level: 1, name: r.name })).toBeVisible()
  }

  await page.goto("/protect/realms")
  await expect(page.getByRole("main").getByRole("link", { name: /^lab/ })).toBeVisible()
  await evidence(page, "12-realms")
  const realms = await call(page, "GET", "/realms?status=active")
  const byName = Object.fromEntries((realms.body as { name: string; id: string; pathLen: number; depth: number }[]).map((r) => [r.name, r]))
  const root = (realms.body as { depth: number; id: string; pathLen: number }[]).find((r) => r.depth === 0)!
  expect(root.pathLen).toBe(REALM_PATH_LEN)
  for (const r of REALMS) expect(byName[r.name].pathLen).toBe(REALM_PATH_LEN - 1)
  save((s) => {
    s.realms.root = root.id
    for (const r of REALMS) s.realms[r.name] = byName[r.name].id
  })

  // What the form checks, the API checks too.
  for (const [body, status] of [
    [{ name: "office", cidr: "10.40.0.0/24" }, 409],
    [{ name: "bad-range", cidr: "10.40.0.1/24" }, 400],
    [{ name: "benchmark", cidr: "198.18.0.0/24" }, 400],
    [{ name: "too-small", cidr: "10.40.0.0/31" }, 400],
  ] as const) {
    expect((await call(page, "POST", "/realms", body)).status, JSON.stringify(body)).toBe(status)
  }
})

test("a manager runs the fleet and does not reshape the tree", async ({ as }) => {
  const mgr = await as("mgr")
  await mgr.goto("/protect/realms")
  await expect(mgr.getByRole("main").getByRole("link", { name: /^office/ })).toBeVisible()
  await expect(mgr.getByRole("button", { name: "New sub-realm" })).toHaveCount(0)
  expect((await call(mgr, "POST", "/realms", { name: "nope", cidr: "10.50.0.0/24" })).status).toBe(403)
})
