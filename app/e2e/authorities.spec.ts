import { asRole, dialog, expect, facet, isMobile, openPage, test, toast } from "./fixtures"

/**
 * The authorities, Manage's own page: Northern Command (a root and an issuing
 * CA) and Lab (one tier), each a card with its hierarchy down to what it
 * issued, and its revocation list. An admin makes
 * one in steps, writes what it is for, sets its lifetimes and publishes its
 * lists again; a manager and an auditor read.
 */

test("the line, then each authority's hierarchy, what it issued and its list", async ({ page }) => {
  await page.goto("/manage/authorities")
  await expect(page.getByRole("heading", { level: 1, name: "Authorities" })).toBeVisible()
  await expect(page.getByText("2 certificate authorities, both post-quantum from root to leaf.")).toBeVisible()

  const nc = page.getByRole("region", { name: "Northern Command" })
  await expect(nc.getByText("Root CA and issuing CA · created", { exact: false })).toBeVisible()
  await expect(nc.getByText("Post-quantum from root to leaf")).toBeVisible()
  // Its hierarchy, root first, each key sealed here, down to what it issued.
  const tiers = nc.getByRole("list", { name: "Northern Command hierarchy" })
  await expect(tiers.getByText("Northern Command Root CA", { exact: true })).toBeVisible()
  await expect(tiers.getByText("Northern Command Issuing CA", { exact: true })).toBeVisible()
  await expect(tiers.getByText("Key sealed")).toHaveCount(2)
  await expect(nc.getByText("signs the issuing CA and its own CRL")).toBeVisible()
  await expect(tiers).toContainText(/Certificates issued.*22\s*issued · 19 valid/)
  await expect(tiers.getByRole("img")).toHaveAccessibleName("19 valid, 1 expired, 2 revoked")
  // Its list: the number and the next update as figures, then where it is served.
  await expect(nc).toContainText(/CRL number\s*14\s*2 revoked/)
  await expect(nc).toContainText(/Next update\s*29 Sep\s*in 6 days/)
  await expect(nc.getByText("https://guardian.example.gov/ca/northern-command/ca.crl")).toBeVisible()

  await nc.getByRole("link", { name: "View certificates" }).click()
  await expect(page).toHaveURL(/\/manage\/certificates\?authority=/)
  await expect(page.getByText(/^Showing \d+–\d+ of 22$/)).toBeVisible()
})

test("an admin publishes the lists again", async ({ page }) => {
  await page.goto("/manage/authorities")
  const nc = page.getByRole("region", { name: "Northern Command" })
  await nc.getByRole("button", { name: "Publish revocation list" }).click()
  await expect(toast(page, "Northern Command: revocation list 15 published.")).toBeVisible()
  await expect(nc.getByText(/^15$/)).toBeVisible()

  // On the record.
  await page.goto("/manage/activity?record=certificates")
  await expect(
    page.locator("main tr, main li").filter({ visible: true }).filter({ hasText: /Published revocation list 15( for Northern Command)?/ })
  ).toContainText("Rhea Okafor")
})

test("a write is on the record at once, though the record was read before it", async ({ page }) => {
  // The record read first and kept, then the write made without leaving the page: the record follows it.
  await page.goto("/manage/activity?record=certificates")
  await expect(await facet(page, "Certificates")).toBeChecked()
  await expect(page.getByText(/^Showing \d+–\d+ of 34$/)).toBeVisible()
  if (isMobile(page)) await page.keyboard.press("Escape")
  await openPage(page, "Manage", "Authorities")
  const nc = page.getByRole("region", { name: "Northern Command" })
  await nc.getByRole("button", { name: "Publish revocation list" }).click()
  await expect(toast(page, "Northern Command: revocation list 15 published.")).toBeVisible()

  await openPage(page, "Manage", "Activity")
  await expect(
    page.locator("main tr, main li").filter({ visible: true }).filter({ hasText: /Published revocation list 15( for Northern Command)?/ })
  ).toContainText("Rhea Okafor")
})

test("an admin edits the lifetimes, and what it is for, in place", async ({ page }) => {
  await page.goto("/manage/authorities")
  const lab = page.getByRole("region", { name: "Lab", exact: true })
  await expect(lab).toContainText(/Default validity\s*Certificates 30 days · revocation lists 7 days/)
  await lab.getByRole("button", { name: "Edit validity" }).click()
  const form = lab.getByRole("form", { name: "Edit validity" })
  await form.getByRole("combobox").first().selectOption("90")
  await form.getByRole("button", { name: "Save" }).click()
  await expect(lab.getByText("Certificates 90 days · revocation lists 7 days")).toBeVisible()

  const nc = page.getByRole("region", { name: "Northern Command" })
  await expect(nc.getByText("No purpose set")).toBeVisible()
  await nc.getByRole("button", { name: "Edit purpose" }).click()
  await nc.getByRole("textbox", { name: "Purpose" }).fill("for the office servers")
  await nc.getByRole("button", { name: "Save" }).click()
  await expect(nc.getByText("for the office servers")).toBeVisible()
})

test("a new authority in steps", async ({ page }) => {
  await page.goto("/manage/authorities")
  await page.getByRole("button", { name: "New authority" }).click()
  const d = dialog(page, "New authority")
  await d.getByRole("button", { name: "Next" }).click()
  await expect(d.getByText("Enter a name of up to 48 characters.")).toBeVisible()
  await d.getByLabel("Name", { exact: true }).fill("Southern Command")
  await d.getByRole("button", { name: "Next" }).click()
  await d.getByRole("button", { name: "Next" }).click()
  await d.getByRole("button", { name: "Next" }).click()
  await expect(d.getByText("Southern Command Root CA, then Southern Command Issuing CA")).toBeVisible()
  await d.getByRole("button", { name: "Create authority" }).click()
  await expect(toast(page, "Southern Command created. Southern Command Issuing CA can now issue certificates.")).toBeVisible()
  await expect(page.getByRole("region", { name: "Southern Command" })).toBeVisible()
})

test("a name whose address is taken is served at the next free one, as the API serves it", async ({ page }) => {
  await page.goto("/manage/authorities")
  await page.getByRole("button", { name: "New authority" }).click()
  const d = dialog(page, "New authority")
  await d.getByLabel("Name", { exact: true }).fill("Northern-Command")
  for (let step = 0; step < 3; step++) await d.getByRole("button", { name: "Next" }).click()
  await d.getByRole("button", { name: "Create authority" }).click()
  const made = page.getByRole("region", { name: "Northern-Command" })
  await expect(made.getByText("https://guardian.example.gov/ca/northern-command-2/ca.crl")).toBeVisible()
})

test.describe("who sees what", () => {
  test("an auditor reads the authorities and changes nothing", async ({ page }) => {
    await asRole(page, "auditor")
    await page.goto("/manage/authorities")
    await expect(page.getByRole("region", { name: "Northern Command" })).toBeVisible()
    await expect(page.getByRole("button", { name: "New authority" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Publish revocation list" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: /^Edit / })).toHaveCount(0)
    // A file is anyone's who reads.
    await expect(page.getByRole("region", { name: "Lab", exact: true }).getByRole("button", { name: "Download" })).toBeVisible()
  })

  test("a manager runs the authorities they made, and sees no other", async ({ page }) => {
    await asRole(page, "manager")
    await page.goto("/manage/authorities")
    const mine = page.getByRole("region", { name: "Northern Command" })
    await expect(mine.getByRole("button", { name: "Publish revocation list" })).toBeVisible()
    await expect(page.getByRole("region", { name: "Lab", exact: true })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "New authority" })).toBeVisible()
  })

  test("a user is told they are not theirs", async ({ page }) => {
    await asRole(page, "user")
    await page.goto("/manage/authorities")
    await expect(page.getByText("Auditor or Manager role required")).toBeVisible()
  })
})
