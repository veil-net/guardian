import { expect, expectRefusal, test } from "./fixtures"

/**
 * Protect's one read of the open findings, read to its end for the map's
 * marks and Nodes needing attention: what it reads again while a next page
 * keeps failing.
 */

test("a retry while the open findings' next page fails reads the page held again, so the marks follow it", async ({
  page,
}) => {
  expectRefusal(page, 429)
  let firsts = 0
  await page.route("**/api/guardian/findings?*", async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get("status") !== "open,acknowledged") return route.fallback()
    if (url.searchParams.has("cursor"))
      return route.fulfill({ status: 429, json: { message: "ThrottlerException: Too Many Requests" } })
    firsts += 1
    const first = await (await route.fetch()).json()
    // Past 200 open findings; by the second read, each on the first page has been resolved.
    await route.fulfill({ json: { items: firsts === 1 ? first.items : [], next: "more" } })
  })
  await page.goto("/protect")
  const marked = page
    .getByRole("region", { name: "Nodes needing attention" })
    .getByRole("listitem")
    .filter({ hasText: "Open finding: Port scan of the office subnet from ws-ops-02" })
  await expect(marked).toHaveCount(1)
  const failed = page.getByRole("alert").filter({ hasText: "Suggested actions could not be loaded" })
  await expect(failed).toBeVisible()

  // Reading on at once would cancel the retry's read of the first page, and the mark would stay.
  await failed.getByRole("button", { name: "Retry" }).click()
  await expect.poll(() => firsts).toBe(2)
  await expect(marked).toHaveCount(0)
  await expect(page.getByRole("alert").filter({ hasText: "Suggested actions could not be loaded" })).toBeVisible()
})
