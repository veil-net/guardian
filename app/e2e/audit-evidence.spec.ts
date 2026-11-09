import type { Page } from "@playwright/test"

import { asRole, dialog, expect, isMobile, test, toast } from "./fixtures"

/**
 * Evidence over the fixture deployment: eighteen items, each downloaded on its
 * own as a link for the period and realm in the address; a signed pack built
 * in steps, also a link, which the record then lists; the packs built, one
 * aborted; and the two keys that sign them, which an admin rotates.
 */
/** A card by its title, which may carry its tip's name after it. */
const card = (page: Page, title: string) =>
  page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: new RegExp(`^${title}`) }) })

const A001 = "5f1c0a2e-0000-4000-8000-00000000a001"

test("every item, what it covers, and its download for the period and realm the address holds", async ({ page }) => {
  await page.goto("/audit/evidence")
  await expect(page.getByRole("heading", { level: 1, name: "Evidence" })).toBeVisible()
  const filter = page.getByRole("tablist", { name: "Filter evidence" })
  for (const name of ["All 18", "Logs 7", "Snapshots 8", "Documents 3"]) await expect(filter.getByRole("tab", { name })).toBeVisible()
  const signIns = page.getByRole("link", { name: "Download Sign-ins" })
  await expect(signIns).toHaveAttribute("href", "/api/guardian/audit/evidence/sign-ins?")
  await expect(signIns).toHaveAttribute("download", "")
  const library = card(page, "Evidence items")
  await expect(library).toContainText("Scope: All records to date · all realms")
  if (!isMobile(page)) await expect(page.getByRole("row").filter({ hasText: "Cryptographic inventory" })).toContainText("Last 90 days observed")

  const covers = page.getByRole("group", { name: "Download scope" })
  await covers.getByLabel("From").fill("2026-01-01")
  await covers.getByLabel("To").fill("2026-06-30")
  // The realm is the top bar's scope, which the address keeps beside the period.
  await expect(covers.getByRole("combobox")).toHaveCount(0)
  await page.getByRole("combobox", { name: "Realm" }).selectOption("office")
  await expect(page).toHaveURL(/\/audit\/evidence\?from=2026-01-01&to=2026-06-30&realm=office$/)
  await expect(library).toContainText("Scope: 1 Jan 2026 to 30 Jun 2026 · office")
  // The period's last day is the picker's; the API's `to` is the instant after it.
  await expect(signIns).toHaveAttribute(
    "href",
    "/api/guardian/audit/evidence/sign-ins?from=2026-01-01T00%3A00%3A00Z&to=2026-07-01T00%3A00%3A00Z&realms=office"
  )
  const [file] = await Promise.all([page.waitForEvent("download"), signIns.click()])
  expect(file.suggestedFilename()).toBe("sign-ins-2026-01-01-to-2026-07-01.csv")

  await filter.getByRole("tab", { name: "Logs 7" }).click()
  await expect(page).toHaveURL(/kind=log/)
  await page.getByRole("combobox", { name: "Framework" }).selectOption({ label: "CPS 230" })
  await expect(library.getByText(/^Showing 1–2 of 2$/)).toBeVisible()
  await page.getByRole("button", { name: "Clear dates" }).click()
  await expect(page).toHaveURL(/\/audit\/evidence\?realm=office&kind=log&framework=cps230$/)
})

test("a pack in steps: frameworks, period and realms, what goes in and what cannot be made, then its link", async ({ page }) => {
  await page.goto("/audit/evidence")
  await page.getByRole("button", { name: "Build evidence pack" }).click()
  const form = dialog(page, "Build evidence pack")
  for (const name of ["SOC 2", "ISO 27001", "CPS 234", "CPS 230", "ASD ISM", "NIST 800-53"]) {
    await expect(form.getByRole("checkbox", { name })).toBeChecked()
    await form.getByRole("checkbox", { name }).click()
  }
  await form.getByRole("button", { name: "Next" }).click()
  await expect(form.getByText("Select at least one framework.")).toBeVisible()
  await form.getByRole("checkbox", { name: "CPS 230" }).click()
  await form.getByRole("button", { name: "Next" }).click()

  await form.getByLabel("From").fill("2026-03-31")
  await form.getByLabel("To", { exact: true }).fill("2026-01-01")
  await form.getByRole("button", { name: "Next" }).click()
  await expect(form.getByText("The end date is before the start date.")).toBeVisible()
  await form.getByLabel("From").fill("2026-01-01")
  await form.getByLabel("To", { exact: true }).fill("2026-03-31")
  await form.getByRole("combobox", { name: "Realms" }).selectOption({ label: "office" })
  await form.getByRole("button", { name: "Next" }).click()

  const review = form.getByRole("definition")
  await expect(review).toHaveText([/^CPS 230\s*Edit$/, /^1 Jan 2026 to 31 Mar 2026\s*Edit$/, /^office\s*Edit$/])
  await expect(form.getByRole("list", { name: "Pack contents" }).getByRole("listitem")).toHaveText([
    /^Node inventory\s*As at download$/,
    /^Credential renewals\s*All records in the period$/,
    /^Network control changes\s*All records in the period$/,
    /^Monitoring coverage\s*As at download$/,
    /^Known gaps\s*As at download$/,
    /signatures: ES384 and ML-DSA-87\.$/,
  ])
  // CPS 230 calls on no access review, so nothing is missing.
  await expect(form.getByRole("note", { name: "Unavailable items" })).toHaveCount(0)

  // SOC 2 does, and no review closed in the first quarter.
  await form.getByRole("button", { name: "Edit frameworks" }).click()
  await form.getByRole("checkbox", { name: "SOC 2" }).click()
  await form.getByRole("button", { name: "Next" }).click()
  await form.getByRole("button", { name: "Next" }).click()
  await expect(form.getByRole("note", { name: "Unavailable items" })).toContainText("Access review: no review was closed in the period.")

  const build = form.getByRole("link", { name: "Build and download pack" })
  await expect(build).toHaveAttribute(
    "href",
    "/api/guardian/audit/packs/new?from=2026-01-01T00%3A00%3A00Z&to=2026-04-01T00%3A00%3A00Z&realms=office&frameworks=soc2%2Ccps230"
  )
  const [pack] = await Promise.all([page.waitForEvent("download"), build.click()])
  expect(pack.suggestedFilename()).toBe("evidence-pack-2026-01-01-to-2026-04-01.zip")
  await expect(toast(page, "Building evidence pack. The download starts automatically and the pack is listed under Evidence packs.")).toBeVisible()
  await expect(form).toHaveCount(0)

  // The record lists it, read again a moment after the link was followed.
  const packs = card(page, "Evidence packs")
  await expect(packs).toContainText("SOC 2, CPS 230 · 1 Jan 2026 to 31 Mar 2026 · office")
  await expect(packs.getByText(/^Showing 1–3 of 3$/)).toBeVisible()
})

test("each pack's status, and its manifest and signatures as links", async ({ page }) => {
  await page.goto("/audit/evidence")
  const packs = card(page, "Evidence packs")
  await expect(packs).toContainText("Aborted")
  await expect(packs).toContainText("None (aborted)")
  if (isMobile(page)) await expect(packs).toContainText("The download ended before the pack was complete.")
  else await expect(packs.getByRole("button", { name: "Why the pack of 28 Oct 2026 was aborted" })).toBeVisible()
  const manifest = packs.getByRole("link", { name: "Manifest for the pack built 1 Oct 2026" })
  await expect(manifest).toHaveAttribute("href", `/api/guardian/audit/packs/${A001}/manifest.json`)
  await expect(packs.getByRole("link", { name: "ES384 signature for the pack built 1 Oct 2026" })).toHaveAttribute(
    "href",
    `/api/guardian/audit/packs/${A001}/signatures/es384`
  )
  const mldsa = packs.getByRole("link", { name: "ML-DSA-87 signature for the pack built 1 Oct 2026" })
  await expect(mldsa).toHaveAttribute("href", `/api/guardian/audit/packs/${A001}/signatures/ml-dsa-87`)
  const [file] = await Promise.all([page.waitForEvent("download"), manifest.click()])
  expect(file.suggestedFilename()).toBe(`manifest-${A001}.json`)
  const [sig] = await Promise.all([page.waitForEvent("download"), mldsa.click()])
  expect(sig.suggestedFilename()).toBe(`manifest-${A001}.json.mldsa87.sig`)

  await packs.getByRole("searchbox", { name: "Search packs" }).fill("s.ibarra")
  await expect(packs.getByText(/^Showing 1–1 of 1$/)).toBeVisible()
})

test("an admin rotates the signing keys after a confirm that says what it does; an auditor reads them", async ({ page }) => {
  await page.goto("/audit/evidence")
  const keys = card(page, "Signing keys")
  const listed = keys.getByRole("list", { name: "Signing keys" }).getByRole("listitem")
  await expect(listed).toHaveCount(2)
  await expect(listed.first()).toContainText("Active")
  await expect(keys.getByLabel("ES384 key fingerprint", { exact: true })).toHaveText("9c41d2a7e0b3f6c58d1e2a4b7c9f0e3d6a8b1c4e7f2a5d8b0c3e6f9a1b4d7e0f")

  await keys.getByRole("button", { name: "Rotate keys" }).click()
  const confirm = dialog(page, "Rotate signing keys?")
  await expect(confirm).toContainText("Retired keys remain listed, so existing packs can still be verified.")
  await confirm.getByRole("button", { name: "Rotate keys" }).click()
  await expect(toast(page, "Signing keys rotated: new ES384 and ML-DSA-87 keys created. Previous keys are retired and remain listed.")).toBeVisible()
  await expect(listed).toHaveCount(4)
  await expect(listed.filter({ hasText: "Retired 3 Nov 2026" })).toHaveCount(2)

  await asRole(page, "auditor")
  await page.reload()
  await expect(card(page, "Signing keys").getByRole("listitem")).toHaveCount(4)
  await expect(page.getByRole("button", { name: "Rotate keys" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Build evidence pack" })).toBeVisible()

  await asRole(page, "user")
  await page.reload()
  await expect(page.getByText("Auditor role required")).toBeVisible()
})
