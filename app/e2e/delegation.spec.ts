import type { Page } from "@playwright/test"

import { commissionToReview, dialog, expect, guardianAs, isMobile, test } from "./fixtures"

/**
 * How this guardian's own delegation stands with Traveller, as `GET /guardian`
 * reports it (`renewal`, `cut`): renewing with nothing by design, failing to
 * renew, or cut from the tree above. None of them stops anything inside this
 * tree, and the console says so — an alarm only where there is something to
 * fix. A signer that keeps failing is the readiness probe's, in
 * `protect.spec.ts`.
 */

const destructive = (page: Page) => page.locator("[data-slot=alert][data-variant=destructive]")
/** A condition of the deployment under the page's header: a status, as nothing here blocks. */
const banner = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text })
const credentialCard = (page: Page) =>
  page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: /^Guardian credential/ }) })

test("offline: a credential with no renewal pair is a fact, not an alarm", async ({ page }) => {
  await guardianAs(page, { renewal: "offline", lastRenewalAt: null, lastRenewalError: null })
  await page.goto("/network")
  const card = credentialCard(page)
  await expect(card).toContainText("Offline · the credential has no renewal endpoint")
  await expect(card).toContainText("Re-issued credential")
  await expect(destructive(page)).toHaveCount(0)

  await page.goto("/network/realms")
  await expect(page.getByRole("heading", { level: 1, name: "Realms" })).toBeVisible()
  await expect(destructive(page)).toHaveCount(0)
})

test("offline: what renews the realm credential is a re-issued credential, never Traveller", async ({ page }) => {
  // In its last fortnight, so the Overview asks for it too.
  await guardianAs(page, { renewal: "offline", notAfter: "2026-10-01T00:00:00Z", lastRenewalAt: null, lastRenewalError: null })
  for (const [path, said] of [
    ["/overview", "Renews with a re-issued credential, put in place on the host."],
    ["/network", "Re-issued credential"],
    ["/network/realms", "The guardian realm renews with a re-issued credential;"],
    ["/network/realms/g", "Renews with a re-issued credential"],
  ]) {
    await page.goto(path)
    await expect(page.getByRole("main"), path).toContainText(said)
    await expect(page.getByRole("main"), path).not.toContainText("Traveller")
  }
  // Settings says how a credential is put in place online too; its rows say it as Protect does.
  await page.goto("/settings")
  await expect(page.getByRole("row", { name: /^Renews with/ })).toContainText("Re-issued credential")
  await expect(page.getByRole("row", { name: /^Last renewal/ })).toContainText("Offline · the credential has no renewal endpoint")
})

test("the windows are the API's: a node credential's, a sub-realm delegation's and the renewal lead", async ({ page }) => {
  await guardianAs(page, { nodeCredentialDays: 30, delegationDays: 170, renewalLeadDays: 7, lastRenewalAt: null })
  await page.goto("/network")
  await expect(credentialCard(page)).toContainText("Not yet due · renews in its last 7 days")
  await page.goto("/settings")
  await expect(page.getByRole("row", { name: /^Last renewal/ })).toContainText("Not yet due · renews in its last 7 days")

  // office has 85 days left: half of a 170-day delegation, on the table a wide screen shows.
  await page.goto("/network/realms")
  if (!isMobile(page))
    await expect(page.getByRole("progressbar", { name: "office delegation remaining" })).toHaveAttribute("aria-valuenow", "50")

  await page.goto("/settings?section=credentials")
  await expect(page.getByRole("row", { name: /^Credential lifetime/ })).toContainText("30 days")
})

test("a mounted credential the API refused is said, with why: on Settings, and in place of the fleet while none is adopted", async ({ page }) => {
  const message = "The mounted credential is for realm realmother, but this guardian runs realm realmheld."
  const refused = { message, at: "2026-09-23T05:40:00Z" }
  // Another realm's, over the one adopted: the realm held runs on.
  await guardianAs(page, { credentialRefused: refused })
  await page.goto("/settings")
  const row = page.getByRole("row", { name: /^Mounted credential/ })
  await expect(row).toContainText("Refused")
  await expect(row).toContainText(message)

  // None adopted: the first-run page says why first.
  await page.unrouteAll()
  await guardianAs(page, { adopted: false, credentialRefused: refused })
  await page.goto("/overview")
  await expect(page.getByRole("heading", { level: 1, name: "Realm credential required" })).toBeVisible()
  const alert = page.getByRole("alert").filter({ hasText: "The mounted realm credential was refused." })
  await expect(alert).toContainText(message)
  await page.goto("/settings")
  await expect(page.getByRole("row", { name: /^Status/ })).toContainText("Not adopted")
  await expect(page.getByRole("row", { name: /^Mounted credential/ })).toContainText(message)
})

test("a mounted credential the signer has not answered for is said as being checked, never as missing", async ({ page }) => {
  const unchecked = { message: "The anchor is not reachable", at: "2026-09-23T05:40:00Z" }
  await guardianAs(page, { adopted: false, credentialUnchecked: unchecked })
  await page.goto("/overview")
  await expect(page.getByRole("heading", { level: 1, name: "Checking the realm credential" })).toBeVisible()
  await expect(page.getByRole("status").filter({ hasText: "The signer has not answered yet." })).toContainText(unchecked.message)
  await expect(page.getByText("Realm credential required")).toHaveCount(0)
  await expect(page.getByText("Copy the realm credential to the host")).toHaveCount(0)

  await page.goto("/settings")
  await expect(page.getByRole("row", { name: /^Status/ })).toContainText("Not adopted")
  const row = page.getByRole("row", { name: /^Mounted credential/ })
  await expect(row).toContainText("Not checked")
  await expect(row).toContainText(unchecked.message)
})

test("failing: said where the tree is shown, and commissioning goes on", async ({ page }) => {
  await guardianAs(page, {
    renewal: "failed",
    lastRenewalAt: "2026-09-12T23:10:00Z",
    lastRenewalError: "renewal with Traveller failed: dial tcp: i/o timeout",
  })
  for (const path of ["/overview", "/network", "/network/realms"]) {
    await page.goto(path)
    const alert = banner(page, "Renewal with Traveller is failing.")
    await expect(alert, path).toBeVisible()
    await expect(alert, path).toContainText(/^Realm credential expires in \d+ days\. Renewal with Traveller is failing\./)
    await expect(alert, path).toContainText("dial tcp: i/o timeout")
    await expect(alert.getByRole("link", { name: "View realm credential" }), path).toHaveAttribute("href", "/settings")
  }
  await page.goto("/network")
  await expect(credentialCard(page)).toContainText("Failing · last succeeded 12 Sep 23:10")
  await page.goto("/settings")
  await expect(page.getByRole("row", { name: /^Last renewal/ })).toContainText(
    "Failing · last succeeded 12 Sep 23:10 · renewal with Traveller failed: dial tcp: i/o timeout"
  )

  await page.goto("/network/nodes")
  await expect(page.getByRole("heading", { level: 1, name: "Nodes" })).toBeVisible()
  await expect(banner(page, "Renewal with Traveller is failing.")).toHaveCount(0)
  // Signed with the root key this host holds, whatever Traveller says.
  await page.getByRole("button", { name: "Commission node" }).click()
  const form = dialog(page, "Commission node")
  await commissionToReview(form, "gateway-3")
  await form.getByRole("button", { name: "Commission and sign" }).click()
  await expect(dialog(page, "gateway-3 commissioned")).toBeVisible()
})

test("cut: said plainly rather than as a failure, and counted in days since it expired", async ({ page }) => {
  // An offline deployment past the credential it was handed: nothing renews it,
  // and nothing inside it stops.
  await guardianAs(page, {
    renewal: "offline",
    cut: true,
    notAfter: "2026-09-16T00:00:00Z",
    lastRenewalAt: null,
    lastRenewalError: null,
  })
  await page.goto("/network")
  const alert = banner(page, "This realm tree is disconnected from the genesis tree.")
  await expect(alert).toBeVisible()
  await expect(alert).not.toHaveAttribute("data-variant", "destructive")
  await expect(destructive(page)).toHaveCount(0)
  await expect(credentialCard(page)).toContainText("days since it expired on 16 Sep 2026")

  await page.goto("/settings")
  await page.getByRole("tablist", { name: "Settings sections" }).getByRole("tab", { name: "Realm credential" }).click()
  await expect(page.getByText(/16 Sep 2026 · expired \d+ days ago · disconnected from the genesis tree/)).toBeVisible()
})
