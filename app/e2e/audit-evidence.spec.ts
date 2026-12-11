import type { Page } from "@playwright/test"

import { asRole, chooseRealm, dialog, expect, isMobile, test, toast } from "./fixtures"

/**
 * Evidence over the fixture deployment: eighteen items, each downloaded on its
 * own as a link for the period in the header and the realm scope, both in the
 * address; a signed pack built in steps, also a link, which the record then
 * lists; the packs built, one aborted and built again; and the two keys that
 * sign them, which an admin rotates after a confirm that says what it does.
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
  await expect(library).toContainText("Downloads cover all records to date, all realms")
  await expect(library.getByText(/^18 items$/)).toBeVisible()
  if (!isMobile(page)) {
    const cbom = page.getByRole("row").filter({ hasText: "Cryptographic inventory" })
    await expect(cbom).toContainText("Last 90 days observed")
    await expect(cbom).toContainText("12 in 5 frameworks")
  }

  // The period is the header's, beside Build evidence pack.
  const covers = page.getByRole("group", { name: "Download period" })
  await covers.getByLabel("From").fill("2026-01-01")
  await covers.getByLabel("To").fill("2026-06-30")
  // The realm is the top bar's scope, which the address keeps beside the period.
  await expect(covers.getByRole("combobox")).toHaveCount(0)
  await chooseRealm(page, "office")
  await expect(page).toHaveURL(/\/audit\/evidence\?from=2026-01-01&to=2026-06-30&realm=office$/)
  await expect(library).toContainText("Downloads cover 1 Jan 2026 to 30 Jun 2026, office")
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
  await expect(library.getByText(/^2 items$/)).toBeVisible()
  // One framework chosen: its requirements by id, and a chip that removes it.
  if (!isMobile(page)) await expect(page.getByRole("row").filter({ hasText: "Credential renewals" })).toContainText("operational-risk, continuity")
  await expect(library.getByText("Framework: CPS 230")).toBeVisible()
  await page.getByRole("button", { name: "Clear dates" }).click()
  await expect(page).toHaveURL(/\/audit\/evidence\?realm=office&kind=log&framework=cps230$/)
  await library.getByRole("button", { name: "Remove the framework filter" }).click()
  await expect(page).toHaveURL(/\/audit\/evidence\?realm=office&kind=log$/)
  await library.getByRole("button", { name: "Clear filters" }).click()
  await expect(page).toHaveURL(/\/audit\/evidence\?realm=office$/)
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
  // Said under the field it belongs to, which is marked so.
  await expect(form.getByText("The end date is before the start date.")).toBeVisible()
  await expect(form.getByLabel("To", { exact: true })).toHaveAttribute("aria-invalid", "true")
  await form.getByLabel("From").fill("2026-01-01")
  await form.getByLabel("To", { exact: true }).fill("2026-03-31")
  // Every realm to start with; none is a problem of its own.
  for (const name of ["guardian", "office", "field", "lab"]) await form.getByRole("checkbox", { name }).click()
  await form.getByRole("button", { name: "Next" }).click()
  await expect(form.getByText("Select at least one realm.")).toBeVisible()
  await form.getByRole("checkbox", { name: "office" }).click()
  await form.getByRole("button", { name: "Next" }).click()

  const review = form.getByRole("definition")
  await expect(review).toHaveText([/^CPS 230\s*Change$/, /^1 Jan 2026 to 31 Mar 2026\s*Change$/, /^office\s*Change$/])
  // What goes in, by how far each reaches, and how the pack is signed and checked.
  await expect(form.getByRole("heading", { name: /^Contents/ })).toHaveText(/Contents\s*· 5 evidence items/)
  await expect(form.getByRole("list", { name: "Pack contents" }).getByRole("listitem")).toHaveText([
    /^All records in the period · 2\s*Credential renewals, Network control changes$/,
    /^As at download · 3\s*Node inventory, Monitoring coverage, Known gaps$/,
  ])
  await expect(form.getByRole("heading", { name: "Signed with ES384 and ML-DSA-87" })).toBeVisible()
  await expect(form).toContainText("sha256sum -c SHA256SUMS")
  // CPS 230 calls on no access review, so nothing is missing.
  await expect(form.getByRole("note", { name: "Unavailable items" })).toHaveCount(0)

  // SOC 2 does, and no review closed in the first quarter.
  await form.getByRole("button", { name: "Change frameworks" }).click()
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
  const built = isMobile(page) ? packs.getByRole("listitem").filter({ hasText: "SOC 2, CPS 230" }) : packs.getByRole("row").filter({ hasText: "SOC 2, CPS 230" })
  await expect(built).toContainText("1 Jan 2026 to 31 Mar 2026 · office")
  await expect(built).toContainText("Complete")
  await expect(packs.getByText(/^Showing 1–3 of 3$/)).toBeVisible()
})

test("each pack's status, and its manifest and signatures as links", async ({ page }) => {
  await page.goto("/audit/evidence")
  const packs = card(page, "Evidence packs")
  await expect(packs).toContainText("Aborted")
  // Why it stopped is said beside it, and it is built again on what it asked for.
  await expect(packs.getByText("The download ended before the pack was complete.").filter({ visible: true })).toBeVisible()
  await expect(packs).toContainText("Signed with ES384 and ML-DSA-87")
  if (!isMobile(page)) {
    const aborted = packs.getByRole("row").filter({ hasText: "CPS 234" })
    await expect(aborted).toContainText("1 Jan 2026 to 30 Sep 2026 · field")
    await expect(aborted).toContainText(/28 Oct 09:10 UTC\s*by s\.ibarra/)
    await expect(aborted).toContainText("None")
  }
  await packs.getByRole("button", { name: "Build again for CPS 234, 1 Jan 2026 to 30 Sep 2026" }).click()
  const again = dialog(page, "Build evidence pack")
  await expect(again.getByRole("checkbox", { name: "CPS 234" })).toBeChecked()
  await expect(again.getByRole("checkbox", { name: "SOC 2" })).not.toBeChecked()
  await again.getByRole("button", { name: "Cancel" }).click()
  await expect(again).toHaveCount(0)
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
  // Each key's family and class.
  await expect(listed.first()).toContainText(/ECDSA P-384\s*·\s*Classical/)
  await expect(listed.last()).toContainText(/FIPS 204\s*·\s*Post-quantum/)

  await keys.getByRole("button", { name: "Rotate keys" }).click()
  const confirm = dialog(page, "Rotate signing keys?")
  // What it does, in order, before the button that does it.
  await expect(confirm.getByRole("definition")).toHaveText([
    "The active ES384 and ML-DSA-87 keys are retired, and new keys of each algorithm are created.",
    "Retired keys remain listed, so existing packs can still be verified.",
    "A retired key cannot be made active again.",
  ])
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
