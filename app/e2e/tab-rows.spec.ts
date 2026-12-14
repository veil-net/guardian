import { expect, settle, tabsThatScrollVertically, test } from "./fixtures"

/**
 * Rows of tabs on a desktop that draws its scrollbars, as Windows and Linux
 * browsers do, and narrow enough that some rows scroll sideways: the sideways
 * scrollbar takes room of its own and never leaves a row scrolling up and
 * down. Headless Chromium hides scrollbars unless told otherwise, so the sweep
 * cannot see this. The browser keeps whatever else the project launches with.
 */
test.use({
  viewport: { width: 800, height: 900 },
  launchOptions: [
    async ({ launchOptions }, use) => {
      const ignored = Array.isArray(launchOptions.ignoreDefaultArgs) ? launchOptions.ignoreDefaultArgs : []
      await use({ ...launchOptions, ignoreDefaultArgs: [...ignored, "--hide-scrollbars"] })
    },
    { scope: "worker" },
  ],
})

/**
 * Each page with a row of tabs in a box that scrolls sideways, and the rows it
 * draws, waited for by name: some come in after the heading. `sideways` are
 * rows too wide for 800 px, so the case the spec is for is there to see.
 */
const PAGES: { path: string; rows: string[]; sideways?: string[] }[] = [
  { path: "/manage/people", rows: ["Filter people"] },
  { path: "/manage/certificates", rows: ["Status"] },
  { path: "/protect/nodes", rows: ["Filter nodes"] },
  { path: "/discover/endpoints", rows: ["Filter endpoints"] },
  { path: "/discover/inventory?tab=observers", rows: ["View", "Filter by coverage"] },
  { path: "/protect/agent?tab=setup", rows: ["AI client", "Where it runs"] },
  { path: "/audit/tests", rows: ["Filter tests"] },
  { path: "/audit/controls", rows: ["Framework", "Filter requirements"], sideways: ["Framework"] },
  { path: "/audit/evidence", rows: ["Filter evidence"] },
  { path: "/audit/reviews", rows: ["Filter accounts"] },
  { path: "/audit/audits", rows: ["Filter audits"] },
  { path: "/audit/audits/5f1c0a2e-0000-4000-8000-00000000c001", rows: ["Filter requests"] },
  { path: "/settings", rows: ["Settings sections"], sideways: ["Settings sections"] },
]

test.describe("rows of tabs with scrollbars drawn @desktop", () => {
  for (const p of PAGES) {
    test(p.path, async ({ page }) => {
      await page.goto(p.path)
      for (const name of p.rows) await expect(page.getByRole("tablist", { name, exact: true })).toBeVisible()
      await settle(page)
      // A row too wide for the page, under a scrollbar the browser drew: with
      // scrollbars hidden the row overflows just the same, and proves nothing.
      for (const name of p.sideways ?? [])
        expect(
          await page
            .getByRole("tablist", { name, exact: true })
            .evaluate((el) => ({ sideways: el.scrollWidth > el.clientWidth, scrollbar: el.getBoundingClientRect().height > el.clientHeight })),
          `${name} scrolls sideways under a drawn scrollbar`
        ).toEqual({ sideways: true, scrollbar: true })
      expect(await tabsThatScrollVertically(page), "tab lists that scroll up and down").toEqual([])
    })
  }
})
