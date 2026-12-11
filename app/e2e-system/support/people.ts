import { existsSync } from "node:fs"
import { join, dirname } from "node:path"

import type { Browser, BrowserContext, Page } from "@playwright/test"

import { BASE, STATE_FILE } from "./env"
import { signIn } from "./keycloak"
import { person, save } from "./state"

/**
 * A browser signed in as somebody, reusing the session they already have when
 * the BFF still honours it: a fresh sign-in costs a one-time code, and a code
 * cannot be used twice, so signing the same person in again within thirty
 * seconds would wait out the step.
 */
export async function signedIn(
  browser: Browser,
  username: string,
  opts: { shots?: string } = {}
): Promise<{ context: BrowserContext; page: Page }> {
  const p = person(username)
  const storage = p.storage && existsSync(p.storage) ? p.storage : undefined
  let context = await browser.newContext({ baseURL: BASE, ignoreHTTPSErrors: true, storageState: storage })
  let page = await context.newPage()

  if (storage) {
    const me = await page.request.get("/api/guardian/auth/me")
    if (me.ok()) {
      const body = (await me.json().catch(() => ({}))) as { roles?: string[] }
      const roles = Array.isArray(body.roles) ? body.roles : []
      const auditorOnly =
        roles.includes("guardian-auditor") &&
        !roles.includes("guardian-admin") &&
        !roles.includes("guardian-manager") &&
        !roles.includes("guardian-user")
      await page.goto(auditorOnly ? "/audit" : "/overview")
      return { context, page }
    }
    await context.close()
    context = await browser.newContext({ baseURL: BASE, ignoreHTTPSErrors: true })
    page = await context.newPage()
  }

  await signIn(page, person(username), { shots: opts.shots })
  const file = join(dirname(STATE_FILE), `session-${username}.json`)
  await context.storageState({ path: file })
  save((s) => {
    s.people[username].storage = file
  })
  return { context, page }
}
