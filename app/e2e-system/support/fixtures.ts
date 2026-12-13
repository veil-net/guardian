/**
 * The system suite's `test`: `as(username)` opens a page signed in as that
 * person, and `as.signedOut(name)` a page signed in as nobody (for a flow that
 * must start signed out, such as an AI client's approval page), each watched
 * for what should never happen on any page —
 *
 * - a JavaScript error or `console.error` from the console itself (failed
 *   requests are left to the assertions, which check every status they expect);
 * - **a 429**: the API's throttle answering an operator's ordinary use, which
 *   would mean the console's own polling can lock its operators out.
 *
 * **No secret ever reaches an `expect`, a log line, a step title or an
 * attachment.** Values are compared by what they look like, never echoed;
 * passwords and codes are typed through `fillSecret` (e2e/shared.ts), since a
 * fill step is titled with what it typed; a failing test attaches
 * one screenshot per page with every `[data-sensitive]` element masked, and
 * nothing else is captured (no trace, no video).
 */
import { test as base, expect, type BrowserContext, type Page } from "@playwright/test"

import { BASE } from "./env"
import { signedIn } from "./people"

type As = ((username: string, opts?: { shots?: string }) => Promise<Page>) & {
  signedOut: (name: string) => Promise<Page>
}

export const test = base.extend<{ as: As }>({
  as: async ({ browser }, use, testInfo) => {
    const opened: { username: string; context: BrowserContext; page: Page }[] = []
    const problems: string[] = []

    const watched = (username: string, context: BrowserContext, page: Page): Page => {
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
    }

    const as = Object.assign(
      async (username: string, opts?: { shots?: string }) => {
        const { context, page } = await signedIn(browser, username, opts)
        return watched(username, context, page)
      },
      {
        signedOut: async (name: string) => {
          const context = await browser.newContext({ baseURL: BASE, ignoreHTTPSErrors: true })
          return watched(name, context, await context.newPage())
        },
      }
    )
    await use(as)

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

export { openPage, rail, sidebar } from "../../e2e/shared"
export { evidence } from "./evidence"
