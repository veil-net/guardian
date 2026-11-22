import { mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { expect, test as base, type Page } from "@playwright/test"

import { ROOT } from "./env"

type Role = "admin" | "manager" | "auditor" | "user"

/** The seeded operators' passwords, from the file setup.sh wrote. Never logged. */
function password(role: Role): string {
  const file = readFileSync(join(ROOT, "secrets", "test-users.env"), "utf8")
  const key = `TEST_${role.toUpperCase()}_PASSWORD=`
  const line = file.split("\n").find((l) => l.startsWith(key))
  if (!line) throw new Error(`secrets/test-users.env has no ${key.slice(0, -1)} — run setup.sh --seed-test-users.`)
  return line.slice(key.length).trim()
}

/**
 * Signs in through Keycloak's own page, as the BFF sends the browser there,
 * consenting to the profile's system-use notice where it shows one.
 */
export async function signIn(page: Page, role: Role) {
  await page.goto("/login")
  await page.getByRole("link", { name: "Sign in", exact: true }).click()
  await page.waitForURL(/\/realms\/guardian\/protocol\/openid-connect\/auth|\/login-actions\//)
  const consent = page.getByRole("checkbox", { name: "I have read this notice and consent to its conditions" })
  if (await consent.count()) await consent.check()
  await page.locator("#username").fill(`test-${role}`)
  await page.locator("#password").fill(password(role))
  await page.locator("#kc-login").click()
  await page.waitForURL(/\/overview$/)
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible()
}

/**
 * Goes to a product, and to one of its pages, by the rail and the sidebar
 * beside it, as an operator would. A page's link may carry a count after its name.
 */
export async function openPage(page: Page, product: string, title?: string) {
  const sidebar = page.locator("[data-slot=sidebar-container]")
  await sidebar.getByRole("navigation", { name: "Products", exact: true }).getByRole("link", { name: product, exact: true }).click()
  if (title)
    await sidebar
      .getByRole("navigation", { name: product, exact: true })
      .getByRole("link", { name: new RegExp(`^${title}( |$)`) })
      .click()
}

/**
 * Revokes and archives whatever the suite created that is still active -- this
 * run's, or one that stopped half way. Only realms named `e2e-*`; nothing else
 * in the stack is touched. Runs through the BFF as a signed-in admin, with the
 * console's own Origin, as the UI would.
 */
export async function sweep(page: Page) {
  const origin = new URL(page.url()).origin
  const write = { headers: { Origin: origin } }
  const realms = (await (await page.request.get("/api/guardian/realms?status=active")).json()) as { id: string; name: string }[]
  for (const realm of realms.filter((r) => r.name.startsWith("e2e-"))) {
    const base = `/api/guardian/realms/${realm.id}`
    const nodes = (await (await page.request.get(`${base}/nodes`)).json()) as { id: string; status: string }[]
    for (const node of nodes.filter((n) => n.status !== "revoked")) {
      expect((await page.request.delete(`${base}/nodes/${node.id}`, write)).ok()).toBe(true)
    }
    expect((await page.request.delete(base, write)).ok()).toBe(true)
  }
}

const SHOTS = join(__dirname, "screenshots")

/** A full-page picture of where the journey is, kept for review. */
export async function shot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true })
  await page.mouse.move(0, 0)
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true })
}

/** Every live test also fails on a console error or an uncaught exception. */
export const test = base.extend({
  page: async ({ page }, use) => {
    const errors: string[] = []
    page.on("console", (m) => {
      // Keycloak's own pages, at /auth, are not ours to police.
      if (m.type() === "error" && !new URL(page.url()).pathname.startsWith("/auth/")) errors.push(`console.error: ${m.text()}`)
    })
    page.on("pageerror", (e) => errors.push(`uncaught: ${e.message}`))
    await use(page)
    expect(errors, "console errors and uncaught exceptions").toEqual([])
  },
})

export { expect }

/** Unique per run, since the stack's database outlives it. */
export const RUN = Date.now().toString(36)
