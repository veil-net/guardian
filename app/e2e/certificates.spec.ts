import type { Page } from "@playwright/test"

import { asRole, dialog, expect, isMobile, savesOf, test, watchSaves } from "./fixtures"

/**
 * Certificate management over the fixture deployment: two authorities
 * (Northern Command, two tiers; Lab, one), 24 certificates — 20 valid, 3 of
 * them expiring, 2 revoked, 2 expired, 21 on post-quantum keys — and 6
 * endpoints, 3 of which fail the post-quantum requirement. The endpoints are
 * Discover's page (endpoints.spec.ts), and the authorities Manage's own
 * (authorities.spec.ts); a served certificate's probe leads there.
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
  test("the line, then every certificate, soonest to end first", async ({ page }) => {
    await page.goto("/manage/certificates")
    await expect(page.getByRole("heading", { level: 1, name: "Certificates" })).toBeVisible()
    await expect(page.getByText("24 certificates from 2 authorities; 2 expired and 3 expire within 30 days.")).toBeVisible()
    await expect(page.getByRole("link", { name: "Export CSV" })).toHaveAttribute("href", "/api/guardian/pki/certificates/export.csv")
    await expect(showing(page, 24)).toBeVisible()

    const status = page.getByRole("tablist", { name: "Status" })
    for (const name of ["All 24", "Valid 20", "Expiring 3", "Expired 2", "Revoked 2"])
      await expect(status.getByRole("tab", { name, exact: true })).toBeVisible()
    // No tabs of pages any more: the authorities are Manage's own page, the endpoints Discover's.
    await expect(page.getByRole("tablist", { name: "View" })).toHaveCount(0)
    // The keys' select counts each.
    await expect(page.getByRole("combobox", { name: "Key" }).getByRole("option")).toHaveText(["Any key", "Post-quantum keys · 21", "Classical keys · 3"])
    // Each filter sits in the address, so a link opens it.
    await status.getByRole("tab", { name: "Expiring 3", exact: true }).click()
    await expect(page).toHaveURL(/\/manage\/certificates\?status=expiring$/)
    await expect(showing(page, 3)).toBeVisible()
    await expect(opener(page, "nexus.office.example.gov")).toBeVisible()

    await page.getByRole("combobox", { name: "Key" }).selectOption("classical")
    await expect(page).toHaveURL(/\/manage\/certificates\?status=expiring&key=classical$/)
    await expect(showing(page, 1)).toBeVisible()
    await page.reload()
    await expect(showing(page, 1)).toBeVisible()
    await expect(page.getByRole("combobox", { name: "Key" })).toHaveValue("classical")
  })

  test("each row's time left, status and where it is served, as the row says them @desktop", async ({ page }) => {
    await page.goto("/manage/certificates")
    const row = (cn: string) => page.getByRole("row").filter({ has: opener(page, cn) })
    await expect(row("staging.office.example.gov").getByRole("cell").nth(2)).toHaveText(/10 d ago\s*13 Sep 2026$/)
    await expect(row("staging.office.example.gov").getByRole("cell").nth(3)).toHaveText("Expired")
    await expect(row("git.office.example.gov").getByRole("cell").nth(2)).toHaveText(/[^\d]9 d\s*2 Oct 2026$/)
    await expect(row("ldap.office.example.gov").getByRole("cell").nth(1)).toHaveText(/ECDSA P-384\s*Classical/)
    await expect(row("mail.example.gov").getByRole("cell").nth(3)).toHaveText(/Revoked\s*17 Sep 2026 · superseded/)
    // Where it is served, and how the latest probe went: that leads to TLS endpoints on its status.
    await expect(row("nexus.office.example.gov").getByRole("cell").nth(4)).toContainText("nexus.office.example.gov:8443")
    await expect(row("nexus.office.example.gov").getByRole("cell").nth(4)).toContainText("Failing")
  })

  test("a served certificate's probe leads to TLS endpoints, on its status", async ({ page }) => {
    await page.goto("/manage/certificates?status=expiring")
    if (isMobile(page)) {
      // A phone's card opens the sheet, where the endpoint's probe is.
      await opener(page, "nexus.office.example.gov").click()
      await sheet(page).getByRole("tab", { name: "Endpoints 1" }).click()
      await expect(sheet(page).getByRole("region", { name: "nexus.office.example.gov:8443" })).toContainText("Failing")
      return
    }
    await page.getByRole("link", { name: /^Failing: .* on nexus\.office\.example\.gov:8443$/ }).click()
    await expect(page).toHaveURL(/\/discover\/endpoints\?filter=failing$/)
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
    await expect(s.getByText("Generated by the requester; never held by guardian")).toBeVisible()
    await expect(s.getByText("41:24:71:9C:0E:5B:AA:13:7F:22:C8:61:D0:4E:9A:AB")).toBeVisible()
    await expect(s.getByText("https://guardian.example.gov/ca/northern-command/ca.crl")).toBeVisible()

    // The chain checked now, at the top whichever tab is open.
    await expect(s.getByRole("status")).toContainText(/^Chain verified for intranet\.office\.example\.gov as a server certificate, against CRL 14: not revoked\./)
    await expect(s).toContainText(/Valid to\s*\d{1,2} \w{3} \d{2}:\d{2} UTC/)
    await expect(s).toContainText(/Renewal window\s*Opens \d{1,2} \w{3} 2026, 30 days before expiry/)

    await s.getByRole("tab", { name: "Chain" }).click()
    await expect(s.getByText("ML-DSA from root to leaf. No certificate in this chain can be forged by a quantum computer.")).toBeVisible()
    await expect(
      s.getByText(/^Verified at .* UTC for intranet\.office\.example\.gov as a server certificate, against CRL 14: not revoked\.$/)
    ).toBeVisible()
    for (const cn of ["Northern Command Root CA", "Northern Command Issuing CA", "intranet.office.example.gov"])
      await expect(s.getByRole("list", { name: "Chain" }).getByText(cn, { exact: true })).toBeVisible()

    await s.getByRole("tab", { name: "Endpoints 1" }).click()
    await expect(s.getByRole("region", { name: "intranet.office.example.gov:443" })).toBeVisible()
    await expect(s.getByRole("region", { name: "intranet.office.example.gov:443" })).toContainText(
      /Passing\s*Post-quantum key exchange and authentication/
    )

    await s.getByRole("tab", { name: "History" }).click()
    await expect(s.getByText("Issued by r.okafor from a signing request")).toBeVisible()
    await expect(s.getByText("First served on intranet.office.example.gov:443, replacing ECDSA P-256")).toBeVisible()

    // Its files, beside Renew and Revoke at its foot.
    await s.getByRole("button", { name: "Download" }).click()
    await expect(page.getByRole("menuitem", { name: "Certificate and chain PEM" })).toHaveAttribute(
      "href",
      "/api/guardian/pki/certificates/4124719C0E5BAA137F22C861D04E9AAB/files/chain"
    )
  })

  test("issuing a key made here hands the key over once, and forgets it", async ({ page }) => {
    await watchSaves(page)
    await page.goto("/manage/certificates")
    await page.getByRole("button", { name: "Issue certificate" }).click()
    const d = dialog(page, "Issue certificate")
    await d.getByText("Generate a key pair").click()
    // Each step by its name, and each problem under its field.
    await expect(d.getByText("Step 1 of 4")).toBeVisible()
    await expect(d.getByRole("list", { name: "Steps" })).toContainText(/Key source.*Subject and names.*Authority.*Review/)
    await d.getByLabel("PKCS#12 passphrase").fill("short")
    await d.getByLabel("Confirm passphrase").fill("short")
    await d.getByRole("button", { name: "Next" }).click()
    await expect(d.getByText("The passphrase must be at least 8 characters.")).toBeVisible()
    await expect(d.getByLabel("PKCS#12 passphrase")).toHaveAttribute("aria-invalid", "true")
    await d.getByLabel("PKCS#12 passphrase").fill("a passphrase of mine")
    await d.getByLabel("Confirm passphrase").fill("a passphrase of mine")
    await d.getByRole("button", { name: "Next" }).click()

    await d.getByLabel("Common name").fill("wiki2.office.example.gov")
    await d.getByPlaceholder("DNS name or IP address").fill("wiki2.office.example.gov")
    await d.getByRole("button", { name: "Add" }).click()
    await d.getByPlaceholder("DNS name or IP address").fill("not a name!")
    await d.getByRole("button", { name: "Add" }).click()
    await expect(d.getByText("not a name! is not a valid DNS name or IP address.")).toBeVisible()
    await expect(d.getByPlaceholder("DNS name or IP address")).toHaveAttribute("aria-invalid", "true")
    await d.getByPlaceholder("DNS name or IP address").fill("")
    await d.getByRole("button", { name: "Next" }).click()
    await d.getByRole("button", { name: "Next" }).click()

    const review = d.getByLabel("What will be issued")
    await expect(review).toContainText("Generated key pair, delivered once")
    await expect(review).toContainText(/Authentication\s*Post-quantum/)
    await d.getByRole("button", { name: "Issue certificate" }).click()

    const done = dialog(page, "Certificate issued")
    await expect(done.getByRole("button", { name: "Download wiki2.office.example.gov.p12" })).toBeVisible()
    await expect(done).toContainText("Shown once. Download it now; it cannot be retrieved later.")
    await expect(done.getByText("wiki2.office.example.gov:443 is now probed for it every 6 hours.")).toBeVisible()
    await expect(done).toContainText(/Authority\s*Northern Command Issuing CA/)
    const [key] = await Promise.all([page.waitForEvent("download"), done.getByRole("button", { name: "Download wiki2.office.example.gov.p12" }).click()])
    expect(key.suggestedFilename()).toBe("wiki2.office.example.gov.p12")
    await expect(done.getByRole("status")).toHaveText("Downloaded")
    // Saved as every browser saves a file made here: from a link in the page, its address kept past the click.
    expect(await savesOf(page)).toEqual([{ href: expect.stringMatching(/^blob:/), attached: true, revokedInClick: false }])
    await done.getByRole("button", { name: "Done" }).click()
    await expect(done).toBeHidden()

    // Asked again, it starts over: the key it handed over is gone.
    await page.getByRole("button", { name: "Issue certificate" }).click()
    await expect(dialog(page, "Issue certificate").getByText("Upload a signing request")).toBeVisible()
    await expect(page.getByText(".p12")).toHaveCount(0)
  })

  test("issuing for a signing request reads it first, and opens what it issued", async ({ page }) => {
    await page.goto("/manage/certificates")
    await page.getByRole("button", { name: "Issue certificate" }).click()
    const d = dialog(page, "Issue certificate")
    await d.getByLabel("Or paste the request").fill("-----BEGIN CERTIFICATE REQUEST-----\nMIIB\n-----END CERTIFICATE REQUEST-----\n")
    await expect(d.getByText(/^Signature verified\./)).toBeVisible()
    await d.getByRole("button", { name: "Next" }).click()
    await expect(d.getByLabel("Common name")).toHaveValue("new.office.example.gov")
    await expect(d.getByText("Prefilled from the request. The names here are what is certified.")).toBeVisible()
    await d.getByRole("button", { name: "Next" }).click()
    await d.getByText("Lab Root CA").click()
    await d.getByRole("button", { name: "Next" }).click()
    await d.getByRole("button", { name: "Issue certificate" }).click()
    const done = dialog(page, "Certificate issued")
    await expect(done.getByText("Certificate", { exact: true })).toBeVisible()
    await expect(done.getByText(".p12")).toHaveCount(0)
    await done.getByRole("button", { name: "Open certificate" }).click()
    await expect(sheet(page).getByText("Server certificate · Lab Root CA")).toBeVisible()
  })

  test("an admin revokes by typing its name, and the list it publishes says so", async ({ page }) => {
    await page.goto("/manage/certificates")
    await open(page, "nexus.office.example.gov")
    await sheet(page).getByRole("button", { name: "Revoke" }).click()
    const d = dialog(page, "Revoke nexus.office.example.gov?")
    // What revoking does, in order, before the name is typed.
    await expect(d.getByRole("term")).toHaveText(["Now", "Served", "Undo"])
    await expect(d.getByRole("definition").first()).toHaveText(
      "Northern Command publishes revocation list 15; clients that check it reject this certificate."
    )
    await expect(d.getByText(/Still served on nexus\.office\.example\.gov:8443/)).toBeVisible()
    const revoke = d.getByRole("button", { name: "Revoke certificate" })
    await expect(revoke).toBeDisabled()
    await d.getByLabel("Reason").selectOption("keyCompromise")
    await d.getByLabel(/^Type .* to confirm$/).fill("nexus.office.example.gov")
    await revoke.click()
    const done = dialog(page, "Certificate revoked")
    await expect(done.getByText(/key compromise\. Revocation list 15 published/)).toBeVisible()
    await done.getByRole("button", { name: "Close" }).first().click()
    await expect(sheet(page).getByText(/^Revoked \d{1,2} \w{3} \d{4} · key compromise$/)).toBeVisible()
    await expect(sheet(page).getByRole("button", { name: "Revoke" })).toHaveCount(0)
  })

  test("renewing for the same key links the two", async ({ page }) => {
    await page.goto("/manage/certificates")
    await open(page, "git.office.example.gov")
    await sheet(page).getByRole("button", { name: "Renew" }).click()
    const d = dialog(page, "Renew git.office.example.gov?")
    await expect(d.getByLabel("PKCS#12 passphrase")).toHaveCount(0)
    await d.getByRole("button", { name: "Renew certificate", exact: true }).click()
    await dialog(page, "Certificate renewed").getByRole("button", { name: "Open certificate" }).click()
    await expect(sheet(page).getByText("Renews", { exact: true })).toBeVisible()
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

  test("a manager issues, renews and revokes the certificates they made", async ({ page }) => {
    await asRole(page, "manager")
    await page.goto("/manage/certificates")
    await expect(page.getByRole("button", { name: "Issue certificate" })).toBeVisible()
    await open(page, "intranet.office.example.gov")
    await expect(sheet(page).getByRole("button", { name: "Renew" })).toBeVisible()
    await expect(sheet(page).getByRole("button", { name: "Revoke" })).toBeVisible()
  })

  test("a manager renews and revokes no certificate of an authority someone else made (R2D-3)", async ({ page }) => {
    // r.okafor issued bench-2 from m.hale's Lab: the API refuses them its renewal and revocation as a manager.
    await asRole(page, "manager")
    await page.goto("/manage/certificates")
    await open(page, "bench-2.lab.example.gov")
    await expect(sheet(page).getByRole("button", { name: "Download" })).toBeVisible()
    await expect(sheet(page).getByRole("button", { name: "Renew" })).toHaveCount(0)
    await expect(sheet(page).getByRole("button", { name: "Revoke" })).toHaveCount(0)
  })

  test("a manager's row menu offers no renewal or revocation of a certificate of an authority someone else made (R3 E-3)", async ({ page, isMobile }) => {
    test.skip(isMobile, "the row menu is the wide table's")
    await asRole(page, "manager")
    await page.goto("/manage/certificates")
    await page.getByRole("button", { name: "More for bench-2.lab.example.gov" }).click()
    await expect(page.getByRole("menuitem", { name: "Open" })).toBeVisible()
    await expect(page.getByRole("menuitem", { name: "Renew…" })).toHaveCount(0)
    await expect(page.getByRole("menuitem", { name: "Revoke…" })).toHaveCount(0)
    await page.keyboard.press("Escape")
    // A control: one they issued from their own authority offers both.
    await page.getByRole("button", { name: "More for intranet.office.example.gov" }).click()
    await expect(page.getByRole("menuitem", { name: "Renew…" })).toBeVisible()
  })

  test("Manage's renewals offer a manager no renewal of a certificate of an authority someone else made (R3 D-1)", async ({ page, isMobile }) => {
    test.skip(isMobile, "the Renew button is the wide row's; a phone's row opens the certificate")
    // bench-2, ending within the month: r.okafor issued it from m.hale's Lab.
    await page.route("**/api/guardian/pki/certificates", async (route) => {
      const response = await route.fetch()
      const body = (await response.json()) as { commonName: string; notAfter: string; status: string }[]
      await route.fulfill({
        response,
        json: body.map((c) => (c.commonName === "bench-2.lab.example.gov" ? { ...c, notAfter: "2026-10-01T00:00:00Z", status: "expiring" } : c)),
      })
    })
    await asRole(page, "manager")
    await page.goto("/manage")
    const renewals = page.getByRole("region", { name: "Certificates to renew" })
    await expect(renewals.getByText("bench-2.lab.example.gov").filter({ visible: true }).first()).toBeVisible()
    await expect(renewals.getByRole("button", { name: /^Renew\b.*bench-2/ })).toHaveCount(0)
  })

  test("a user is told it is not theirs", async ({ page }) => {
    await asRole(page, "user")
    await page.goto("/manage/certificates")
    await expect(page.getByText("Auditor or Manager role required")).toBeVisible()
  })
})
