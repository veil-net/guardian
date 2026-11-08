import type { Locator, Page } from "@playwright/test"

import { asRole, dialog, expect, isMobile, test, toast } from "./fixtures"

/**
 * Access reviews over the fixture deployment, which has two admins: November's
 * open, started by the break-glass admin, so the fixture's admin (Rhea Okafor)
 * decides the rest but her own row, which no other admin may decide, and
 * closes it; Q3's closed by the admin who did not start it, its own row
 * undecided; Q2's closed by its starter alone, with no other admin then. Both
 * closed ones say they had no independent reviewer. Separation of duties
 * exactly as the API enforces it: nobody decides their own row, the starter
 * decides no admin's, and closes only when no other admin is enabled; every
 * row some admin may decide is decided first.
 */
const B001 = "5f1c0a2e-0000-4000-8000-00000000b001"
const B003 = "5f1c0a2e-0000-4000-8000-00000000b003"
const HALE = "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0002"
const BREAK_GLASS = "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0006"

/** A write to the API as the console's own page sends one: its Origin is the console's. */
const write = (page: Page, baseURL: string | undefined, method: "PATCH" | "POST", path: string, data: object) =>
  page.request.fetch(`/api/guardian/audit/reviews/${path}`, { method, data, headers: { origin: new URL(baseURL!).origin } })

/** The review open below the list. */
const reviewCard = (page: Page, title: string) =>
  page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: new RegExp(`^${title}`) }) })

/** An account's row in the review: a table row on a wide screen, a list item on a phone. */
const account = (scope: Locator, page: Page, username: string) =>
  isMobile(page)
    ? scope.getByRole("list", { name: "Accounts in the review" }).getByRole("listitem").filter({ hasText: new RegExp(`^${username}`) })
    : scope.getByRole("row", { name: username, exact: true })

async function decide(page: Page, scope: Locator, username: string, decision: "Keep" | "Change" | "Remove", note?: string) {
  await scope.getByRole("button", { name: `Edit decision for ${username}` }).click()
  const form = scope.getByRole("form", { name: `Edit decision for ${username}` })
  await form.getByRole("radio", { name: decision }).check()
  if (note) await form.getByRole("textbox", { name: `Note on ${username}` }).fill(note)
  await form.getByRole("button", { name: "Save decision" }).click()
  await expect(toast(page, `${username}: ${decision.toLowerCase()}, on the review’s record.`).last()).toBeVisible()
  await expect(form).toHaveCount(0)
}

test("the reviews newest first, and the open one below with what bears on each account", async ({ page }) => {
  await page.goto("/audit/reviews")
  await expect(page.getByRole("heading", { level: 1, name: "Access reviews" })).toBeVisible()
  const list = isMobile(page) ? page.getByRole("list", { name: "Reviews" }).getByRole("listitem") : page.locator("main table").first().locator("tbody tr")
  await expect(list).toHaveText([/November 2026.*Open/, /Q3 2026.*Closed/, /Q2 2026.*Closed/])
  if (!isMobile(page)) {
    await expect(list.nth(1)).toContainText("No independent reviewer")
    await expect(list.nth(2)).toContainText("No independent reviewer")
    await expect(list.first().getByRole("progressbar", { name: "Access review · November 2026: 2 of 6 decided" })).toBeVisible()
    await expect(list.first().getByRole("link", { name: "Access review · November 2026 as CSV" })).toHaveAttribute(
      "href",
      `/api/guardian/audit/reviews/${B003}/review.csv`
    )
  }

  const card = reviewCard(page, "Access review · November 2026")
  await expect(card).toContainText("Started by kc-break-glass, 2 Nov 2026 · counts over 1 Aug 2026 to 31 Oct 2026")
  const filter = card.getByRole("tablist", { name: "Filter the review" })
  for (const name of ["All 6", "To decide 4", "Decided 2"]) await expect(filter.getByRole("tab", { name })).toBeVisible()
  await expect(account(card, page, "m.hale")).toContainText(/Keep.*by kc-break-glass, 2 Nov 2026/)
  await expect(account(card, page, "j.wren")).toContainText(isMobile(page) ? "Manager · disabled · 2 machines" : "Manager · disabled")
  const [file] = await Promise.all([page.waitForEvent("download"), card.getByRole("link", { name: "Review CSV" }).click()])
  expect(file.suggestedFilename()).toBe(`access-review-${B003}.csv`)
})

test("an admin decides every account another admin may not, then closes the review, her own row undecided", async ({ page, baseURL }) => {
  await page.goto(`/audit/reviews?review=${B003}`)
  const card = reviewCard(page, "Access review · November 2026")
  // Her own row: the other admin started the review, so decides no admin's: nobody may decide it.
  await expect(account(card, page, "r.okafor")).toContainText(/Undecided.*Yours: no other admin may decide it, so it stays undecided/)
  await expect(card.getByRole("button", { name: "Edit decision for r.okafor" })).toBeDisabled()
  // Closing waits for every row some admin may decide.
  await expect(card.getByRole("button", { name: "Close review" })).toBeDisabled()
  const early = await write(page, baseURL, "POST", `${B003}/close`, {})
  expect(early.status()).toBe(409)
  expect(((await early.json()) as { message: string }).message).toBe("3 accounts are still to be decided.")

  await decide(page, card, "j.wren", "Remove", "Left in August")
  await expect(account(card, page, "j.wren")).toContainText(/Remove.*by r\.okafor.*Left in August/)
  // Not the starter, so the break-glass admin's row is this admin's to decide.
  await decide(page, card, "kc-break-glass", "Keep")
  await decide(page, card, "s.ibarra", "Change", "Auditor role only")
  await expect(card.getByRole("tab", { name: "To decide 1" })).toBeVisible()

  await card.getByRole("button", { name: "Close review" }).click()
  const close = dialog(page, "Close Access review · November 2026?")
  await expect(close).toContainText("Closed, no row can be decided again")
  await expect(close).toContainText("1 row no other admin may decide stays undecided, and the review records that it had no independent reviewer.")
  await close.getByLabel("Note").fill("Quarterly review")
  await close.getByRole("button", { name: "Close review" }).click()
  await expect(toast(page, "Access review · November 2026 is closed, with no independent reviewer on its record.")).toBeVisible()
  await expect(card).toContainText("closed by r.okafor")
  await expect(card.getByText("No independent reviewer")).toBeVisible()
  await expect(account(card, page, "r.okafor")).toContainText("Undecided")
  await expect(card.getByRole("button", { name: /^(Edit decision|Close review)/ })).toHaveCount(0)

  // Closed, it takes no decision.
  const late = await write(page, baseURL, "PATCH", `${B003}/items/${HALE}`, { decision: "remove" })
  expect(late.status()).toBe(409)
  expect(((await late.json()) as { message: string }).message).toBe("That review is closed.")
})

test("the admin who starts a review decides neither their own row nor another admin's, nor closes it", async ({ page, baseURL }) => {
  await page.goto("/audit/reviews")
  await page.getByRole("button", { name: "Start review" }).click()
  const start = dialog(page, "Start an access review")
  await start.getByLabel(/^Title/).fill("Spec review")
  await start.getByLabel("From").fill("2026-07-01")
  await start.getByLabel("To", { exact: true }).fill("2026-09-30")
  await start.getByRole("button", { name: "Start review" }).click()
  await expect(toast(page, "Spec review started: 6 accounts to decide.")).toBeVisible()
  await expect(page).toHaveURL(/\/audit\/reviews\?review=/)

  const card = reviewCard(page, "Spec review")
  await expect(card).toContainText("counts over 1 Jul 2026 to 30 Sep 2026")
  await expect(card).toContainText("You started this review: your own row, the admins' rows and closing it are for another admin.")
  await expect(card.getByRole("button", { name: "Edit decision for r.okafor" })).toBeDisabled()
  await expect(card.getByRole("button", { name: "Edit decision for kc-break-glass" })).toBeDisabled()
  // Her own row is the other admin's to decide; the other admin's is nobody's: not its holder's, nor the starter's.
  await expect(account(card, page, "r.okafor")).toContainText("Yours: another admin decides it")
  await expect(account(card, page, "kc-break-glass")).toContainText("No other admin may decide it, so it stays undecided")
  await expect(card.getByRole("button", { name: "Edit decision for m.hale" })).toBeEnabled()
  const closeButton = card.getByRole("button", { name: "Close review" })
  await expect(closeButton).toBeDisabled()
  await closeButton.locator("xpath=..").hover()
  await expect(page.locator("[data-slot=tooltip-content]")).toContainText("An admin other than the one who started the review closes it.")

  // The API refuses what the console says, in the same words.
  const id = new URL(page.url()).searchParams.get("review")!
  const decided = await write(page, baseURL, "PATCH", `${id}/items/${BREAK_GLASS}`, { decision: "keep" })
  expect(decided.status()).toBe(409)
  expect(((await decided.json()) as { message: string }).message).toBe(
    "kc-break-glass is an admin: an admin other than the one who started the review decides it."
  )
  const closed = await write(page, baseURL, "POST", `${id}/close`, {})
  expect(closed.status()).toBe(409)
  expect(((await closed.json()) as { message: string }).message).toBe("An admin other than the one who started the review closes it.")
})

test("a review closed with no other admin says it had no independent reviewer", async ({ page }) => {
  await page.goto(`/audit/reviews?review=${B001}`)
  const card = reviewCard(page, "Access review · Q2 2026")
  await expect(card).toContainText("closed by r.okafor, 30 Jun 2026")
  await expect(card.getByText("No independent reviewer")).toBeVisible()
  // Her own row, and the other admin's, which she as the starter could not decide.
  await expect(account(card, page, "r.okafor")).toContainText("Undecided")
  await expect(account(card, page, "kc-break-glass")).toContainText("Undecided")
  await expect(account(card, page, "j.wren")).toContainText("Moves to field support")
  await expect(card.getByRole("button", { name: /^(Edit decision|Close review)/ })).toHaveCount(0)
})

test("an auditor reads the reviews and decides nothing; a user is told they are not theirs", async ({ page }) => {
  await asRole(page, "auditor")
  await page.goto("/audit/reviews")
  await expect(reviewCard(page, "Access review · November 2026")).toBeVisible()
  await expect(page.getByRole("button", { name: /^(Start review|Close review|Edit decision)/ })).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Review CSV" })).toBeVisible()

  await asRole(page, "user")
  await page.reload()
  await expect(page.getByText("Access reviews need guardian-auditor")).toBeVisible()
})
