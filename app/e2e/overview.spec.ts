import type { Page } from "@playwright/test"

import { asRole, dialog, expect, expectScope, isMobile, nodeSheet, productPages, test } from "./fixtures"

/**
 * The suite's home: each product's posture in a figure tile from the reads the
 * console already makes, what needs attention grouped by severity, and the
 * main action.
 */
const needsAttention = (page: Page) => page.getByRole("region", { name: "Needs attention" })
const attention = (page: Page) => needsAttention(page).getByRole("listitem")

/** A product's tile in the posture strip: on a phone the whole tile is its link. */
const area = (page: Page, product: string) =>
  page.getByRole("region", { name: "Posture" }).getByRole("group", { name: new RegExp(`^${product} · `) })

test("each product the role may use is summed up, and leads to its product", async ({ page }) => {
  await page.goto("/overview")
  for (const product of ["Discover", "Protect", "Manage", "Audit"]) await expect(area(page, product)).toBeVisible()

  // The figure in the page's colour; the counts carry the levels, each with its mark.
  const protect = area(page, "Protect")
  await expect(protect).toContainText("15of 18 nodes reporting")
  for (const count of ["expired", "expire within 7 days", "blocked"]) await expect(protect.getByRole("listitem").filter({ hasText: count })).toHaveCount(1)
  // The fleet's one phone is switched off: said apart, as away, and still one of the 18.
  await expect(protect.getByRole("listitem").filter({ hasText: "away" })).toHaveText("1away")
  await expect(protect.getByRole("img")).toHaveAccessibleName("15 reporting, 2 not reporting, 1 away")
  await protect.getByRole("link", { name: "Open Protect" }).click()
  await expect(page).toHaveURL(/\/protect$/)
})

test("Discover sums every realm's inventory, its mix has words, and it leads to Discover's overview", async ({ page }) => {
  await page.goto("/overview")
  const discover = area(page, "Discover")
  // The bar in severity order: the worst first.
  await expect(discover.getByRole("img", { name: /^Risk mix: \d+ critical, \d+ high, \d+ medium, \d+ quantum-safe, \d+ not assessed, \d+ no cryptography$/ })).toBeVisible()
  await expect(discover).toContainText(/\d+%/)
  await expect(discover).toContainText("19 of 39 cryptographic pairs")
  await discover.getByRole("link", { name: "Open Discover" }).click()
  await expect(page).toHaveURL(/\/discover$/)
  // The same sum, every realm's, on Discover's own overview.
  await expect(page.getByRole("region", { name: "Readiness" })).toContainText("19 of 39 cryptographic pairs")
})

test("needs attention groups by severity, worst first, and each row leads to where it is dealt with", async ({ page }) => {
  await page.goto("/overview")
  await expect(needsAttention(page).getByRole("heading", { level: 3 })).toHaveText([/^Critical\s*2$/, /^High\s*5$/, /^Medium\s*4$/, /^Low\s*2$/])
  const critical = needsAttention(page).getByRole("list", { name: /^Critical/ }).getByRole("listitem")
  await expect(critical).toHaveCount(2)
  await expect(needsAttention(page).getByRole("list", { name: /^Low/ })).toContainText("require only a client update")
  // The accounts, as Manage says them: locked out High, pending setup Medium, disabled with a role Low.
  await expect(needsAttention(page).getByRole("list", { name: /^High/ })).toContainText("Sol Ibarra: locked out")
  await expect(needsAttention(page).getByRole("list", { name: /^Medium/ })).toContainText("Thi Nguyen: pending setup")
  await expect(needsAttention(page).getByRole("list", { name: /^Low/ })).toContainText("Jo Wren: disabled, still holds a role")
  const rows = attention(page)
  await expect(rows.first()).toContainText("rugged-04")
  await expect(rows.first()).toContainText("expired")
  await expect(rows.first()).toContainText("Expired")

  await rows.first().getByRole("button").click()
  await expect(nodeSheet(page, "rugged-04")).toBeVisible()
  await expect(page).toHaveURL(/\/overview$/)
  await page.keyboard.press("Escape")

  // Critical pairs say why, as the API rates them, and lead to that realm's, filtered.
  await expect(rows.filter({ hasText: "at critical risk in office" })).toContainText(
    "A NULL cipher suite, TLS 1.1 or earlier, TLS 1.2 or earlier with RSA key transport or a key exchange without forward secrecy or authentication, or an SHA-1 SSH key exchange."
  )
  await rows.filter({ hasText: "at critical risk in office" }).getByRole("link").click()
  await expect(page).toHaveURL(/\/discover\/inventory\?realm=office&risk=critical$/)
  await expect(page.getByText(/^Showing \d+–\d+ of 4$/)).toBeVisible()
  await page.goBack()

  // The quickest fixes lead to the client-blocked pairs whose server is ready.
  await rows.filter({ hasText: "in office require only a client update" }).getByRole("link").click()
  await expect(page).toHaveURL(/\/discover\/inventory\?realm=office&blocker=ready$/)
  await expect(page.getByText(/^Showing \d+–\d+ of 2$/)).toBeVisible()
  await page.goBack()

  // The realm the links above named is the top bar's scope now: the record opens on it, and its address keeps it.
  await rows.filter({ hasText: "refused in the last 24 h" }).getByRole("link").click()
  await expect(page).toHaveURL(/\/protect\/renewals\?realm=office$/)
  await expectScope(page, "office")
})

test("a phone that is away, its credential lapsed, is in no list of what needs attention", async ({ page }) => {
  await page.goto("/overview")
  // phone-ana's credential is a week past its date, and nothing is asked of anyone: it renews on its next start.
  await expect(needsAttention(page).getByRole("heading", { level: 3 })).toHaveText([/^Critical\s*2$/, /^High\s*5$/, /^Medium\s*4$/, /^Low\s*2$/])
  await expect(attention(page).filter({ hasText: "rugged-04" })).toHaveCount(1)
  await expect(attention(page).filter({ hasText: "phone-ana" })).toHaveCount(0)
  // One expired, and it is the computer on the shelf: the phone is not counted with it.
  await expect(area(page, "Protect").getByRole("listitem").filter({ hasText: "expired" })).toHaveText("1expired")

  // Nor in Protect's own list, nor on the sidebar's count of expiring nodes.
  await page.goto("/protect")
  const care = page.getByRole("region", { name: "Nodes needing attention" })
  await expect(care.getByRole("listitem")).toHaveCount(4)
  await expect(care.getByRole("listitem").filter({ hasText: "phone-ana" })).toHaveCount(0)
  await expect(productPages(page, "Protect").locator("li", { hasText: "Nodes" }).getByText("3 expiring")).toBeAttached()
})

test("the main action is commissioning, for a manager and up", async ({ page }) => {
  await page.goto("/overview")
  await page.getByRole("button", { name: "Commission node" }).click()
  await expect(dialog(page, "Commission node")).toBeVisible()
})

test("the whole fleet's CBOM downloads from the header @desktop", async ({ page }) => {
  test.skip(isMobile(page), "a phone keeps the one main action")
  await page.goto("/overview")
  const cbom = page.getByRole("link", { name: "Export CBOM" })
  await expect(cbom).toHaveAttribute("href", /^\/api\/guardian\/inventory\/cbom\?window=7d&source=all&policy=nist$/)
  await expect(cbom).toHaveAttribute("download", "")
})

test("a user sees Protect alone, and nothing is asked that a user may not read", async ({ page }) => {
  await asRole(page, "user")
  const asked: string[] = []
  page.on("request", (r) => {
    if (/\/api\/guardian\/(accounts|pki|audit|inventory|realms\/[^/]+\/inventory)/.test(r.url())) asked.push(r.url())
  })
  await page.goto("/overview")
  await expect(area(page, "Protect")).toBeVisible()
  for (const product of ["Discover", "Manage", "Audit"]) await expect(area(page, product)).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Commission node" })).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Export CBOM" })).toHaveCount(0)
  await expect(attention(page).filter({ hasText: "refused" })).toHaveCount(0)
  expect(asked).toEqual([])
})

test("the bootstrap-admin question can be dismissed or followed", async ({ page }) => {
  await page.goto("/overview")
  // A question, not a fault: a status under the page's header, which a phone folds to one line.
  const banner = page.getByRole("status").filter({ hasText: "Confirm bootstrap-admin is disabled" })
  await expect(banner).toBeVisible()
  await banner.getByRole("button", { name: "Dismiss" }).click()
  await expect(banner).toBeHidden()

  await page.reload()
  await page.getByRole("link", { name: "Post-install steps" }).click()
  await expect(page).toHaveURL(/\/deployment$/)
})
