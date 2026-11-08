/**
 * The system suite's `test`: `as(username)` opens a page signed in as that
 * person, watched for what should never happen on any page —
 *
 * - a JavaScript error or `console.error` from the console itself (failed
 *   requests are left to the assertions, which check every status they expect);
 * - **a 429**: the API's throttle answering an operator's ordinary use, which
 *   would mean the console's own polling can lock its operators out.
 *
 * **No secret ever reaches an `expect`, a log line, a step title or an
 * attachment.** Values are compared by what they look like, never echoed;
 * passwords and codes are typed through `fillSecret` (keycloak.ts), since a
 * fill step is titled with what it typed; a failing test attaches
 * one screenshot per page with every `[data-sensitive]` element masked, and
 * nothing else is captured (no trace, no video).
 */
import { test as base, expect, type BrowserContext, type Page } from "@playwright/test"

import { CONSOLE_ROOM, room } from "./pace"
import { signedIn } from "./people"

type As = (username: string, opts?: { shots?: string }) => Promise<Page>

export const test = base.extend<{ as: As }>({
  as: async ({ browser }, use, testInfo) => {
    const opened: { username: string; context: BrowserContext; page: Page }[] = []
    const problems: string[] = []

    await use(async (username, opts) => {
      // The room an operator on an address of their own would have (pace.ts).
      await room(CONSOLE_ROOM)
      const { context, page } = await signedIn(browser, username, opts)
      page.on("pageerror", (e) => problems.push(`${username}: uncaught ${e.message}`))
      page.on("console", (m) => {
        if (m.type() !== "error") return
        const text = m.text()
        if (text.startsWith("Failed to load resource") || page.url().includes("/auth/")) return
        problems.push(`${username}: console.error ${text}`)
      })
      page.on("response", (r) => {
        if (r.status() === 429) problems.push(`${username}: 429 from ${new URL(r.url()).pathname}`)
      })
      opened.push({ username, context, page })
      return page
    })

    if (testInfo.status !== testInfo.expectedStatus) {
      for (const { username, page } of opened) {
        const shot = await page
          .screenshot({ fullPage: true, mask: [page.locator("[data-sensitive]")] })
          .catch(() => null)
        if (shot) await testInfo.attach(`${username}.png`, { body: shot, contentType: "image/png" })
      }
    }
    for (const { context } of opened) await context.close().catch(() => undefined)
    expect(problems, "errors on the console's pages, or throttling").toEqual([])
  },
})

export { expect }

/** The rail: the products the signed-in role may use, and Stack & compliance and Settings at its foot. */
export const rail = (page: Page) =>
  page.locator("[data-slot=sidebar-container]").getByRole("navigation", { name: "Products", exact: true })

/**
 * Goes to a product, and to one of its pages, by the rail and the sidebar
 * beside it, as an operator would. A page's link may carry a count after its name.
 */
export async function openPage(page: Page, product: string, title?: string) {
  await rail(page).getByRole("link", { name: product, exact: true }).click()
  if (title)
    await page
      .locator("[data-slot=sidebar-container]")
      .getByRole("navigation", { name: product, exact: true })
      .getByRole("link", { name: new RegExp(`^${title}( |$)`) })
      .click()
}

export { evidence } from "./evidence"
