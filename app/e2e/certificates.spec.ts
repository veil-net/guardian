import type { Page } from "@playwright/test"

import { asRole, dialog, expect, isMobile, test, toast } from "./fixtures"

/**
 * Certificate management over the fixture deployment: two authorities
 * (Northern Command, two tiers; Lab, one), 24 certificates — 20 valid, 3 of
 * them expiring, 2 revoked, 2 expired, 21 quantum-safe — and 6 endpoints, 3 of
 * which fail the post-quantum requirement.
 */

/** "Showing 1–10 of 24": how many rows the filters leave. */
const showing = (page: Page, n: number) => page.getByText(new RegExp(`^Showing \\d+–\\d+ of ${n}$`))

const sheet = (page: Page) => page.locator("[data-slot=sheet-content]")

/** The button that opens a certificate: its name on a wide screen, its whole row on a phone. */
const opener = (page: Page, cn: string) =>
  page.getByRole("button", { name: new RegExp(`^Open ${cn.replaceAll(".", "\\.")}(?![\\w.-])`) })

/** Finds a certificate by its name, then opens its sheet. */
async function open(page: Page, cn: string) {
  await page.getByRole("searchbox", { name: "Search certificates" }).fill(cn)
  await opener(page, cn).click()
}

test.describe("certificates", () => {
  test("the figures, then every certificate, soonest to end first", async ({ page }) => {
    await page.goto("/manage/certificates")
    await expect(page.getByRole("heading", { level: 1, name: "Certificates" })).toBeVisible()
    await expect(page.getByText("under 2 authorities")).toBeVisible()
    await expect(page.getByText("soonest git.office, in 9 days")).toBeVisible()
    await expect(page.getByText("probed · see endpoints")).toBeVisible()
    await expect(showing(page, 24)).toBeVisible()

    const status = page.getByRole("tablist", { name: "Status" })
    for (const name of ["All 24", "Valid 20", "Expiring 3", "Revoked 2", "Expired 2"])
      await expect(status.getByRole("tab", { name, exact: true })).toBeVisible()
    await status.getByRole("tab", { name: "Expiring 3", exact: true }).click()
    await expect(showing(page, 3)).toBeVisible()
    await expect(opener(page, "nexus.office.example.gov")).toBeVisible()

    await page.getByRole("combobox", { name: "Key" }).selectOption("classical")
    await expect(showing(page, 1)).toBeVisible()
  })

  test("a serial, with or without its colons, finds its certificate", async ({ page }) => {
    await page.goto("/manage/certificates")
    await page.getByRole("searchbox", { name: "Search certificates" }).fill("41247 19c0e")
    await expect(page.getByText("No certificate matches.")).toBeVisible()
    await page.getByRole("searchbox", { name: "Search certificates" }).fill("41:24:71:9C")
    await expect(showing(page, 1)).toBeVisible()
    await page.getByRole("searchbox", { name: "Search certificates" }).fill("4124719c0e5b")
    await expect(showing(page, 1)).toBeVisible()
  })

  test("its sheet: what it certifies, its chain checked now, where it is served, its record", async ({ page }) => {
    await page.goto("/manage/certificates")
    await open(page, "intranet.office.example.gov")
    const s = sheet(page)
    await expect(s.getByText("Server certificate · Northern Command Issuing CA")).toBeVisible()
    await expect(s.getByText("made where it is used; guardian never held it")).toBeVisible()
    await expect(s.getByText("41:24:71:9C:0E:5B:AA:13:7F:22:C8:61:D0:4E:9A:AB")).toBeVisible()
    await expect(s.getByText("https://guardian.example.gov/ca/northern-command/ca.crl")).toBeVisible()

    await s.getByRole("tab", { name: "Chain" }).click()
    await expect(s.getByText("ML-DSA from the root to the leaf. Nothing in this chain could be forged by a quantum computer.")).toBeVisible()
    await expect(s.getByText(/^Verified at .* for intranet\.office\.example\.gov as a server, against CRL 14: not revoked\.$/)).toBeVisible()
    for (const cn of ["Northern Command Root CA", "Northern Command Issuing CA", "intranet.office.example.gov"])
      await expect(s.getByRole("list", { name: "Chain" }).getByText(cn, { exact: true })).toBeVisible()

    await s.getByRole("tab", { name: "Endpoints 1" }).click()
    await expect(s.getByRole("region", { name: "intranet.office.example.gov:443" })).toBeVisible()
    await expect(s.getByText("Holds: post-quantum key exchange and authentication")).toBeVisible()

    await s.getByRole("tab", { name: "History" }).click()
    await expect(s.getByText("r.okafor issued it from a signing request")).toBeVisible()
    await expect(s.getByText("First served on intranet.office.example.gov:443, replacing ECDSA P-256")).toBeVisible()

    await s.getByRole("button", { name: "Download" }).click()
    await expect(page.getByRole("menuitem", { name: "Certificate and chain PEM" })).toHaveAttribute(
      "href",
      "/api/guardian/pki/certificates/4124719C0E5BAA137F22C861D04E9AAB/files/chain"
    )
  })

  test("issuing a key made here hands the key over once, and forgets it", async ({ page }) => {
    await page.goto("/manage/certificates")
    await page.getByRole("button", { name: "Issue certificate" }).click()
    const d = dialog(page, "Issue a certificate")
    await d.getByText("Make the key here").click()
    await d.getByLabel("Passphrase for the file").fill("short")
    await d.getByLabel("Again").fill("short")
    await d.getByRole("button", { name: "Next" }).click()
    await expect(d.getByText("The file's passphrase is 8 characters or more.")).toBeVisible()
    await d.getByLabel("Passphrase for the file").fill("a passphrase of mine")
    await d.getByLabel("Again").fill("a passphrase of mine")
    await d.getByRole("button", { name: "Next" }).click()

    await d.getByLabel("Common name").fill("wiki2.office.example.gov")
    await d.getByPlaceholder("A name or address to add").fill("wiki2.office.example.gov")
    await d.getByRole("button", { name: "Add" }).click()
    await d.getByPlaceholder("A name or address to add").fill("not a name!")
    await d.getByRole("button", { name: "Add" }).click()
    await expect(d.getByText("not a name! is not a DNS name or an address.")).toBeVisible()
    await d.getByPlaceholder("A name or address to add").fill("")
    await d.getByRole("button", { name: "Next" }).click()
    await d.getByRole("button", { name: "Next" }).click()

    const review = d.getByLabel("What will be issued")
    await expect(review).toContainText("a key made here, handed over once")
    await expect(review).toContainText(/Authentication\s*pqc/)
    await d.getByRole("button", { name: "Issue certificate" }).click()

    const done = dialog(page, "Issued")
    await expect(done.getByRole("button", { name: "Download wiki2.office.example.gov.p12" })).toBeVisible()
    await expect(done.getByText("Guardian starts probing wiki2.office.example.gov:443 for it, every 6 hours.")).toBeVisible()
    await done.getByRole("button", { name: "Close" }).first().click()
    await expect(done).toBeHidden()

    // Asked again, it starts over: the key it handed over is gone.
    await page.getByRole("button", { name: "Issue certificate" }).click()
    await expect(dialog(page, "Issue a certificate").getByText("Upload a signing request")).toBeVisible()
    await expect(page.getByText(".p12")).toHaveCount(0)
  })

  test("issuing for a signing request reads it first, and opens what it issued", async ({ page }) => {
    await page.goto("/manage/certificates")
    await page.getByRole("button", { name: "Issue certificate" }).click()
    const d = dialog(page, "Issue a certificate")
    await d.getByLabel("Or paste it").fill("-----BEGIN CERTIFICATE REQUEST-----\nMIIB\n-----END CERTIFICATE REQUEST-----\n")
    await expect(d.getByText(/^Its signature verifies\./)).toBeVisible()
    await d.getByRole("button", { name: "Next" }).click()
    await expect(d.getByLabel("Common name")).toHaveValue("new.office.example.gov")
    await expect(d.getByText("From the request. What you change here is what is certified.")).toBeVisible()
    await d.getByRole("button", { name: "Next" }).click()
    await d.getByText("Lab Root CA").click()
    await d.getByRole("button", { name: "Next" }).click()
    await d.getByRole("button", { name: "Issue certificate" }).click()
    const done = dialog(page, "Issued")
    await expect(done.getByText("The certificate", { exact: true })).toBeVisible()
    await expect(done.getByText(".p12")).toHaveCount(0)
    await done.getByRole("button", { name: "Open the certificate" }).click()
    await expect(sheet(page).getByText("Server certificate · Lab Root CA")).toBeVisible()
  })

  test("an admin revokes by typing its name, and the list it publishes says so", async ({ page }) => {
    await page.goto("/manage/certificates")
    await open(page, "nexus.office.example.gov")
    await sheet(page).getByRole("button", { name: "Revoke" }).click()
    const d = dialog(page, "Revoke nexus.office.example.gov?")
    await expect(d.getByText(/Still served on nexus\.office\.example\.gov:8443/)).toBeVisible()
    const revoke = d.getByRole("button", { name: "Revoke certificate" })
    await expect(revoke).toBeDisabled()
    await d.getByLabel("Reason").selectOption("keyCompromise")
    await d.getByLabel(/^Type .* to confirm$/).fill("nexus.office.example.gov")
    await revoke.click()
    const done = dialog(page, "Revoked")
    await expect(done.getByText(/key compromise\. List 15 published/)).toBeVisible()
    await done.getByRole("button", { name: "Close" }).first().click()
    await expect(sheet(page).getByText(/^revoked .*, key compromise$/)).toBeVisible()
    await expect(sheet(page).getByRole("button", { name: "Revoke" })).toHaveCount(0)
  })

  test("renewing for the same key links the two", async ({ page }) => {
    await page.goto("/manage/certificates")
    await open(page, "git.office.example.gov")
    await sheet(page).getByRole("button", { name: "Renew" }).click()
    const d = dialog(page, "Renew git.office.example.gov?")
    await expect(d.getByLabel("Passphrase for the file")).toHaveCount(0)
    await d.getByRole("button", { name: "Renew", exact: true }).click()
    await dialog(page, "Renewed").getByRole("button", { name: "Open the certificate" }).click()
    await expect(sheet(page).getByText("Renews", { exact: true })).toBeVisible()
  })
})

test.describe("authorities", () => {
  test("each authority's tiers, counts and lists, and an admin publishes again", async ({ page }) => {
    await page.goto("/manage/certificates?tab=authorities")
    const nc = page.getByRole("region", { name: "Northern Command" })
    await expect(nc.getByText("A root and an issuing CA under it · made", { exact: false })).toBeVisible()
    await expect(nc.getByText("pqc throughout")).toBeVisible()
    await expect(nc.getByText("signs the issuing CA and its own list")).toBeVisible()
    await expect(nc.getByText("https://guardian.example.gov/ca/northern-command/ca.crl")).toBeVisible()
    await nc.getByRole("button", { name: "Publish revocation list" }).click()
    await expect(toast(page, "Northern Command: list 15 published.")).toBeVisible()
  })

  test("an admin edits the lifetimes in place", async ({ page }) => {
    await page.goto("/manage/certificates?tab=authorities")
    const lab = page.getByRole("region", { name: "Lab", exact: true })
    await expect(lab.getByText("Issues for 30 days by default · lists valid 7 days")).toBeVisible()
    await lab.getByRole("button", { name: "Edit lifetimes" }).click()
    const form = lab.getByRole("form", { name: "Edit lifetimes" })
    await form.getByRole("combobox").first().selectOption("90")
    await form.getByRole("button", { name: "Save" }).click()
    await expect(lab.getByText("Issues for 90 days by default · lists valid 7 days")).toBeVisible()
  })

  test("a new authority in steps", async ({ page }) => {
    await page.goto("/manage/certificates?tab=authorities")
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
})

test.describe("endpoints", () => {
  test("every endpoint against the requirement, and a managed one opens its certificate", async ({ page }) => {
    await page.goto("/manage/certificates?tab=endpoints")
    const filter = page.getByRole("tablist", { name: "Filter endpoints" })
    for (const name of ["All 6", "Failing 3", "Holding 3"]) await expect(filter.getByRole("tab", { name, exact: true })).toBeVisible()
    if (isMobile(page)) return
    await expect(page.getByText("Not issued here")).toHaveCount(2)
    await page.getByRole("button", { name: "pkg.office.example.gov", exact: true }).click()
    await expect(sheet(page).getByText("Server certificate · Northern Command Issuing CA")).toBeVisible()
  })

  test("the dashboard's failing figure leads to the failing endpoints", async ({ page }) => {
    await page.goto("/manage/certificates")
    await page.getByRole("link", { name: /Endpoints that fail post-quantum/ }).click()
    await expect(page).toHaveURL(/tab=endpoints&filter=failing/)
    await expect(page.getByRole("tablist", { name: "Filter endpoints" }).getByRole("tab", { name: "Failing 3" })).toHaveAttribute(
      "aria-selected",
      "true"
    )
  })

  test("a manager watches an endpoint, and it is probed at once", async ({ page }) => {
    await asRole(page, "manager")
    await page.goto("/manage/certificates?tab=endpoints")
    await page.getByRole("button", { name: "Watch an endpoint" }).click()
    const d = dialog(page, "Watch an endpoint")
    await d.getByLabel("Host").fill("https://wiki.office.example.gov")
    await d.getByRole("button", { name: "Watch and probe" }).click()
    await expect(d.getByText("A host is a name or an address, not a URL.")).toBeVisible()
    await d.getByLabel("Host").fill("wiki.office.example.gov")
    await d.getByRole("button", { name: "Watch and probe" }).click()
    await expect(toast(page, "wiki.office.example.gov:443 probed: unreachable.")).toBeVisible()
    await expect(page.getByRole("tablist", { name: "Filter endpoints" }).getByRole("tab", { name: "All 7" })).toBeVisible()
  })
})

test.describe("who sees what", () => {
  test("an auditor reads it all and acts on nothing", async ({ page }) => {
    await asRole(page, "auditor")
    await page.goto("/manage/certificates")
    await expect(showing(page, 24)).toBeVisible()
    await expect(page.getByRole("button", { name: "Issue certificate" })).toHaveCount(0)
    await open(page, "intranet.office.example.gov")
    await expect(sheet(page).getByRole("button", { name: "Download" })).toBeVisible()
    await expect(sheet(page).getByRole("button", { name: "Renew" })).toHaveCount(0)
    await expect(sheet(page).getByRole("button", { name: "Revoke" })).toHaveCount(0)
  })

  test("a manager issues and renews, and leaves revoking and authorities to an admin", async ({ page }) => {
    await asRole(page, "manager")
    await page.goto("/manage/certificates")
    await expect(page.getByRole("button", { name: "Issue certificate" })).toBeVisible()
    await open(page, "intranet.office.example.gov")
    await expect(sheet(page).getByRole("button", { name: "Renew" })).toBeVisible()
    await expect(sheet(page).getByRole("button", { name: "Revoke" })).toHaveCount(0)
    await page.keyboard.press("Escape")
    await page.goto("/manage/certificates?tab=authorities")
    await expect(page.getByRole("button", { name: "New authority" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Publish revocation list" })).toHaveCount(0)
  })

  test("a user is told it is not theirs", async ({ page }) => {
    await asRole(page, "user")
    await page.goto("/manage/certificates")
    await expect(page.getByText("Certificates need guardian-auditor")).toBeVisible()
  })
})
