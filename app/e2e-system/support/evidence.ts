import { join } from "node:path"

import type { Locator, Page } from "@playwright/test"

/**
 * A screenshot of what a reviewer would want to see -- only with
 * `ci/system/run.sh --evidence`, which names the directory; nothing is captured
 * otherwise. Every `[data-sensitive]` element is masked, and whatever else the
 * caller names: a TOTP secret on Keycloak's setup page, say.
 */
export async function evidence(page: Page, name: string, mask: Locator[] = []): Promise<void> {
  const dir = process.env.SYSTEM_EVIDENCE
  if (!dir) return
  await page.screenshot({
    path: join(dir, `${name}.png`),
    fullPage: true,
    mask: [page.locator("[data-sensitive]"), ...mask],
  })
}
