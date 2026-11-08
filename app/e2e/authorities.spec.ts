import { asRole, dialog, expect, openPage, test, toast } from "./fixtures"

/**
 * The authorities, Manage's own page: Northern Command (a root and an issuing
 * CA) and Lab (one tier), each with its tiers, counts and lists. An admin makes
 * one in steps, writes what it is for, sets its lifetimes and publishes its
 * lists again; a manager and an auditor read.
 */

test("the figures, then each authority's tiers, counts and lists", async ({ page }) => {
  await page.goto("/manage/authorities")
  await expect(page.getByRole("heading", { level: 1, name: "Authorities" })).toBeVisible()
  const strip = page.getByRole("region", { name: "At a glance" })
  await expect(strip).toContainText(/Authorities\s*2\s*2 post-quantum throughout/)
  await expect(strip).toContainText(/Issued\s*24\s*20 still valid/)
  await expect(strip).toContainText(/Lists next due\s*29 Sep 2026/)
  await strip.getByRole("link", { name: "Revoked", exact: true }).click()
  await expect(page).toHaveURL(/\/manage\/certificates\?status=revoked$/)
  await expect(page.getByText(/^Showing \d+–\d+ of 2$/)).toBeVisible()

  await page.goto("/manage/authorities")
  const nc = page.getByRole("region", { name: "Northern Command" })
  await expect(nc.getByText("A root and an issuing CA under it · made", { exact: false })).toBeVisible()
  await expect(nc.getByText("pqc throughout")).toBeVisible()
  await expect(nc.getByText("signs the issuing CA and its own list")).toBeVisible()
  await expect(nc.getByText("https://guardian.example.gov/ca/northern-command/ca.crl")).toBeVisible()
})

test("an admin publishes the lists again", async ({ page }) => {
  await page.goto("/manage/authorities")
  const nc = page.getByRole("region", { name: "Northern Command" })
  await nc.getByRole("button", { name: "Publish revocation list" }).click()
  await expect(toast(page, "Northern Command: list 15 published.")).toBeVisible()
  await expect(nc.getByText(/^15$/)).toBeVisible()

  // On the record.
  await page.goto("/manage/activity?record=certificates")
  await expect(
    page.locator("main tr, main li").filter({ visible: true }).filter({ hasText: /Published (Northern Command’s|a) revocation list 15/ })
  ).toContainText("Rhea Okafor")
})

test("a write is on the record at once, though the record was read before it", async ({ page }) => {
  // The record read first and kept, then the write made without leaving the page: the record follows it.
  await page.goto("/manage/activity?record=certificates")
  await expect(page.getByRole("tablist", { name: "Record" }).getByRole("tab", { name: "Certificates 34" })).toHaveAttribute("aria-selected", "true")
  await openPage(page, "Manage", "Authorities")
  const nc = page.getByRole("region", { name: "Northern Command" })
  await nc.getByRole("button", { name: "Publish revocation list" }).click()
  await expect(toast(page, "Northern Command: list 15 published.")).toBeVisible()

  await openPage(page, "Manage", "Activity")
  await expect(
    page.locator("main tr, main li").filter({ visible: true }).filter({ hasText: /Published (Northern Command’s|a) revocation list 15/ })
  ).toContainText("Rhea Okafor")
})

test("an admin edits the lifetimes, and what it is for, in place", async ({ page }) => {
  await page.goto("/manage/authorities")
  const lab = page.getByRole("region", { name: "Lab", exact: true })
  await expect(lab.getByText("Issues for 30 days by default · lists valid 7 days")).toBeVisible()
  await lab.getByRole("button", { name: "Edit lifetimes" }).click()
  const form = lab.getByRole("form", { name: "Edit lifetimes" })
  await form.getByRole("combobox").first().selectOption("90")
  await form.getByRole("button", { name: "Save" }).click()
  await expect(lab.getByText("Issues for 90 days by default · lists valid 7 days")).toBeVisible()

  const nc = page.getByRole("region", { name: "Northern Command" })
  await expect(nc.getByText("No purpose written")).toBeVisible()
  await nc.getByRole("button", { name: "Edit what it is for" }).click()
  await nc.getByRole("textbox", { name: "What it is for" }).fill("for the office servers")
  await nc.getByRole("button", { name: "Save" }).click()
  await expect(nc.getByText("for the office servers")).toBeVisible()
})

test("a new authority in steps", async ({ page }) => {
  await page.goto("/manage/authorities")
  await page.getByRole("button", { name: "New authority" }).click()
  const d = dialog(page, "New authority")
  await d.getByRole("button", { name: "Next" }).click()
  await expect(d.getByText("Give it a name, 48 characters at most.")).toBeVisible()
  await d.getByLabel("Name", { exact: true }).fill("Southern Command")
  await d.getByRole("button", { name: "Next" }).click()
  await d.getByRole("button", { name: "Next" }).click()
  await d.getByRole("button", { name: "Next" }).click()
  await expect(d.getByText("Southern Command Root CA, then Southern Command Issuing CA")).toBeVisible()
  await d.getByRole("button", { name: "Make the authority" }).click()
  await expect(toast(page, "Southern Command made: Southern Command Issuing CA issues from now.")).toBeVisible()
  await expect(page.getByRole("region", { name: "Southern Command" })).toBeVisible()
})

test("the authorities were a tab of Certificates: an old link lands here", async ({ page }) => {
  const res = await page.request.get("/manage/certificates?tab=authorities", { maxRedirects: 0 })
  expect(res.status()).toBe(308)
  expect(res.headers()["location"]).toBe("/manage/authorities?tab=authorities")
  await page.goto("/manage/certificates?tab=authorities")
  await expect(page.getByRole("heading", { level: 1, name: "Authorities" })).toBeVisible()
  // And Certificates has no tabs left.
  await page.goto("/manage/certificates")
  await expect(page.getByRole("tablist", { name: "View" })).toHaveCount(0)
})

test.describe("who sees what", () => {
  test("a manager and an auditor read the authorities and change nothing", async ({ page }) => {
    for (const role of ["manager", "auditor"] as const) {
      await asRole(page, role)
      await page.goto("/manage/authorities")
      await expect(page.getByRole("region", { name: "Northern Command" })).toBeVisible()
      await expect(page.getByRole("button", { name: "New authority" })).toHaveCount(0)
      await expect(page.getByRole("button", { name: "Publish revocation list" })).toHaveCount(0)
      await expect(page.getByRole("button", { name: /^Edit / })).toHaveCount(0)
      // A file is anyone's who reads.
      await expect(page.getByRole("region", { name: "Lab", exact: true }).getByRole("button", { name: "Download" })).toBeVisible()
    }
  })

  test("a user is told they are not theirs", async ({ page }) => {
    await asRole(page, "user")
    await page.goto("/manage/authorities")
    await expect(page.getByText("Authorities need guardian-auditor")).toBeVisible()
  })
})
