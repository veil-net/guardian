/**
 * The system suite's `test`: `as(username)` opens a page signed in as that
 * person, watched for what should never happen on any page —
 *
 * - a JavaScript error or `console.error` from the console itself (failed
 *   requests are left to the assertions, which check every status they expect);
 * - **a 429**: the API's throttle answering an operator's ordinary use, which
 *   would mean the console's own polling can lock its operators out.
 *
 * **No secret ever reaches an `expect`, a log line or an attachment.** Values
 * are compared by what they look like, never echoed; a failing test attaches
 * one screenshot per page with every `[data-sensitive]` element masked, and
 * nothing else is captured (no trace, no video).
 */
import { join } from "node:path"

import { test as base, expect, type BrowserContext, type Page } from "@playwright/test"

import { signedIn } from "./people"

type As = (username: string) => Promise<Page>

export const test = base.extend<{ as: As }>({
  as: async ({ browser }, use, testInfo) => {
    const opened: { username: string; context: BrowserContext; page: Page }[] = []
    const problems: string[] = []

    await use(async (username) => {
      const { context, page } = await signedIn(browser, username)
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

/**
 * A screenshot of what a reviewer would want to see, with every
 * `[data-sensitive]` element masked -- only with `run.sh --evidence`, which
 * names the directory. Nothing is captured otherwise.
 */
export async function evidence(page: Page, name: string): Promise<void> {
  const dir = process.env.SYSTEM_EVIDENCE
  if (!dir) return
  await page.screenshot({ path: join(dir, `${name}.png`), fullPage: true, mask: [page.locator("[data-sensitive]")] })
}
