import type { Page } from "@playwright/test"

import { asRole, dialog, expect, isMobile, openPage, test, toast } from "./fixtures"

/**
 * Discover's TLS endpoints, over the fixture deployment: 6 endpoints this
 * guardian probes, 3 of which negotiate post-quantum key exchange and 3 fail. They
 * were a tab of Certificates before the products redesign; they are a page of
 * Discover now, with every action and role as it was.
 */

const filter = (page: Page) => page.getByRole("tablist", { name: "Filter endpoints" })

test("every endpoint against the requirement, and a managed one opens its certificate", async ({ page }) => {
  await page.goto("/discover/endpoints")
  await expect(page.getByRole("heading", { level: 1, name: "TLS endpoints" })).toBeVisible()
  const summary = page.getByRole("region", { name: "Endpoint summary" })
  await expect(summary.getByRole("group", { name: "Requirement · Key exchange" })).toContainText("of 6 negotiate post-quantum key exchange")
  await expect(summary.getByRole("img", { name: "3 passing, 3 failing, 0 unreachable" })).toBeVisible()
  // How they authenticate, and when the certificates served on them run out: the 4 issued here and the 2 from elsewhere, once each.
  await expect(summary.getByRole("group", { name: "Certificates · Authentication" })).toContainText("of 6 authenticate with ML-DSA")
  const expiry = summary.getByRole("group", { name: "Certificates · Expiry" })
  await expect(expiry).toContainText(/3\s*of 6 certificates served expire within 30 days/)
  await expect(expiry.getByRole("img", { name: "3 within 30 days, 3 later" })).toBeVisible()
  for (const name of ["All 6", "Failing 3", "Passing 3", "Unreachable 0"]) await expect(filter(page).getByRole("tab", { name, exact: true })).toBeVisible()
  await filter(page).getByRole("tab", { name: "Failing 3", exact: true }).click()
  await expect(page.getByText(/^Showing \d+–\d+ of 3$/)).toBeVisible()
  if (isMobile(page)) return
  await filter(page).getByRole("tab", { name: "All 6", exact: true }).click()
  // Each status as its dot and word, the failing ones first.
  await expect(page.locator("table tbody tr").first()).toContainText("Failing")
  // A certificate from elsewhere is named by its issuer and dated from the probe, as one issued here is from its record.
  const mail = page.locator("table tbody tr").filter({ hasText: "mail.example.gov:443" })
  await expect(mail).toContainText("Issued by Example TLS RSA CA")
  await expect(mail.getByTitle("CN=Example TLS RSA CA,O=Example Trust Services,C=US")).toBeVisible()
  await expect(mail.getByRole("progressbar", { name: "mail.example.gov:443 certificate time left" })).toBeVisible()
  await expect(mail).toContainText("304 d")
  const own = page.locator("table tbody tr").filter({ hasText: "guardian.example.gov:443" })
  await expect(own).toContainText("Issued by Guardian Internal CA")
  await expect(own).toContainText("18 d")
  await expect(page.locator("table tbody tr").filter({ hasText: "nexus.office.example.gov:8443" })).toContainText("14 d")
  await expect(page.getByText("Issued externally", { exact: true })).toHaveCount(0)
  await page.getByRole("button", { name: "pkg.office.example.gov", exact: true }).click()
  await expect(page.locator("[data-slot=sheet-content]").getByText("Server certificate · Northern Command Issuing CA")).toBeVisible()
})

test("the requirement's tile shows the failing ones, and again all", async ({ page }) => {
  await page.goto("/discover/endpoints")
  const requirement = page.getByRole("region", { name: "Endpoint summary" }).getByRole("group", { name: "Requirement · Key exchange" })
  await requirement.getByRole("button", { name: "Show failing" }).click()
  await expect(filter(page).getByRole("tab", { name: "Failing 3" })).toHaveAttribute("aria-selected", "true")
  await requirement.getByRole("button", { name: "Show all" }).click()
  await expect(filter(page).getByRole("tab", { name: "All 6" })).toHaveAttribute("aria-selected", "true")
})

test("a certificate served on a failing endpoint leads here, filtered to the failing ones", async ({ page }) => {
  await page.goto("/manage/certificates?status=expiring")
  if (isMobile(page)) {
    // A phone's card opens the certificate, whose endpoint leads here.
    await page.getByRole("button", { name: /^Open nexus\.office\.example\.gov/ }).click()
    const served = page.locator("[data-slot=sheet-content]")
    await served.getByRole("tab", { name: "Endpoints 1" }).click()
    await served.getByRole("region", { name: "nexus.office.example.gov:8443" }).getByRole("link", { name: "TLS endpoints" }).click()
  } else {
    await page.getByRole("link", { name: /^Failing: .* on nexus\.office\.example\.gov:8443$/ }).click()
  }
  await expect(page).toHaveURL(/\/discover\/endpoints\?filter=failing$/)
  await expect(filter(page).getByRole("tab", { name: "Failing 3" })).toHaveAttribute("aria-selected", "true")
})

test("a manager watches an endpoint, and it is probed at once", async ({ page }) => {
  await asRole(page, "manager")
  await page.goto("/discover/endpoints")
  await page.getByRole("button", { name: "Watch endpoint" }).click()
  const d = dialog(page, "Watch endpoint")
  await d.getByLabel("Host").fill("https://wiki.office.example.gov")
  await d.getByRole("button", { name: "Watch and probe" }).click()
  await expect(d.getByText("Enter a host name or IP address, not a URL.")).toBeVisible()
  await d.getByLabel("Host").fill("wiki.office.example.gov")
  await d.getByRole("button", { name: "Watch and probe" }).click()
  await expect(toast(page, "wiki.office.example.gov:443 probed: unreachable.")).toBeVisible()
  await expect(filter(page).getByRole("tab", { name: "All 7" })).toBeVisible()
})

test("a manager probes one now, probes all, and stops watching one @desktop", async ({ page }) => {
  test.skip(isMobile(page), "the row actions are the wide table's")
  await asRole(page, "manager")
  await page.goto("/discover/endpoints")
  await page.getByRole("button", { name: "Probe mail.example.gov:443 now" }).click()
  await expect(toast(page, "mail.example.gov:443 probed: failed.")).toBeVisible()

  let probeAllPosts = 0
  let releaseProbeAll: (() => void) | null = null
  const probeAllGate = new Promise<void>((resolve) => {
    releaseProbeAll = resolve
  })
  await page.route("**/api/guardian/pki/endpoints/probe", async (route) => {
    if (route.request().method() === "POST") {
      probeAllPosts += 1
      await probeAllGate
    }
    await route.continue()
  })
  await page.getByRole("button", { name: "Probe all" }).evaluate((el) => {
    const b = el as HTMLButtonElement
    b.focus()
    b.click()
    b.click()
  })
  const probingBtn = page.getByRole("button", { name: "Probing…", exact: true })
  await expect(probingBtn).toBeDisabled()
  await expect(probingBtn).toHaveAttribute("aria-disabled", "true")
  await expect.poll(() => probeAllPosts).toBe(1)
  releaseProbeAll!()
  await expect(toast(page, "Probed 6 endpoints.")).toBeVisible()
  expect(probeAllPosts).toBe(1)

  await page.getByRole("button", { name: "More actions for mail.example.gov:443" }).click()
  await page.getByRole("menuitem", { name: "Stop watching…" }).click()
  const confirmStop = dialog(page, "Stop watching mail.example.gov:443?")
  await expect(confirmStop).toBeVisible()
  await confirmStop.getByRole("button", { name: "Stop watching" }).click()
  await expect(toast(page, "Stopped watching mail.example.gov:443.")).toBeVisible()
  await expect(filter(page).getByRole("tab", { name: "All 5" })).toBeVisible()
})

test("an auditor reads them from Discover and acts on nothing", async ({ page }) => {
  await asRole(page, "auditor")
  await page.goto("/overview")
  await openPage(page, "Discovery", "TLS endpoints")
  await expect(page).toHaveURL(/\/discover\/endpoints$/)
  await expect(filter(page).getByRole("tab", { name: "All 6" })).toBeVisible()
  for (const name of ["Watch endpoint", "Probe all", /^Probe .* now$/, /^More actions for /])
    await expect(page.getByRole("button", { name })).toHaveCount(0)
})

test("a user is told they are not theirs", async ({ page }) => {
  await asRole(page, "user")
  const asked: string[] = []
  page.on("request", (r) => {
    if (r.url().includes("/api/guardian/pki/")) asked.push(r.url())
  })
  await page.goto("/discover/endpoints")
  await expect(page.getByText("Auditor or Manager role required")).toBeVisible()
  await expect(page.getByText("TLS endpoints are available to the Auditor, Manager and Admin roles.")).toBeVisible()
  await expect(page.getByRole("button", { name: "Watch endpoint" })).toHaveCount(0)
  expect(asked).toEqual([])
})

test("Round 11: synchronous double-clicks on Probe now, Stop watching, and CertificateSheet EndpointCard Probe now", async ({ page }) => {
  await asRole(page, "manager")

  // 1. Desktop table row Probe ... now and Stop watching dialog.
  if (!isMobile(page)) {
    let singleProbePosts = 0
    let releaseSingleProbe: (() => void) | null = null
    const singleProbeGate = new Promise<void>((resolve) => {
      releaseSingleProbe = resolve
    })
    let stopDeletes = 0
    let releaseStop: (() => void) | null = null
    const stopGate = new Promise<void>((resolve) => {
      releaseStop = resolve
    })
    await page.route("**/api/guardian/pki/endpoints/*/probe", async (route) => {
      if (route.request().method() === "POST") {
        singleProbePosts += 1
        await singleProbeGate
      }
      await route.continue()
    })
    await page.route("**/api/guardian/pki/endpoints/*", async (route) => {
      if (route.request().method() === "DELETE") {
        stopDeletes += 1
        await stopGate
      }
      await route.continue()
    })

    await page.goto("/discover/endpoints")
    await page.getByRole("button", { name: "Probe mail.example.gov:443 now" }).evaluate((el) => {
      const b = el as HTMLButtonElement
      b.focus()
      b.click()
      b.click()
    })
    await expect.poll(() => singleProbePosts).toBe(1)
    releaseSingleProbe!()
    await expect(toast(page, "mail.example.gov:443 probed: failed.")).toBeVisible()
    expect(singleProbePosts).toBe(1)

    await page.getByRole("button", { name: "More actions for mail.example.gov:443" }).click()
    await page.getByRole("menuitem", { name: "Stop watching…" }).click()
    const confirmStop = dialog(page, "Stop watching mail.example.gov:443?")
    await expect(confirmStop).toBeVisible()
    await confirmStop.getByRole("button", { name: "Stop watching" }).evaluate((el) => {
      const b = el as HTMLButtonElement
      b.focus()
      b.click()
      b.click()
    })
    const stoppingBtn = confirmStop.getByRole("button", { name: "Stopping…" })
    await expect(stoppingBtn).toBeDisabled()
    await expect(stoppingBtn).toHaveAttribute("aria-disabled", "true")
    await expect(stoppingBtn).toBeFocused()
    await expect(stoppingBtn.locator('[data-slot="spinner"]')).toBeVisible()
    await expect.poll(() => stopDeletes).toBe(1)
    releaseStop!()
    await expect(toast(page, "Stopped watching mail.example.gov:443.")).toBeVisible()
    expect(stopDeletes).toBe(1)
    await page.unroute("**/api/guardian/pki/endpoints/*/probe")
    await page.unroute("**/api/guardian/pki/endpoints/*")
  }

  // 2. EndpointCard Probe now inside CertificateSheet: POST count === 1 and no accessible status role while "Probing…".
  let cardProbePosts = 0
  let releaseCardProbe: (() => void) | null = null
  const cardProbeGate = new Promise<void>((resolve) => {
    releaseCardProbe = resolve
  })
  await page.route("**/api/guardian/pki/endpoints/*/probe", async (route) => {
    if (route.request().method() === "POST") {
      cardProbePosts += 1
      await cardProbeGate
    }
    await route.continue()
  })

  await page.goto("/manage/certificates?status=expiring")
  await page.getByRole("button", { name: /^Open nexus\.office\.example\.gov/ }).click()
  const certSheet = page.locator("[data-slot=sheet-content]")
  await certSheet.getByRole("tab", { name: "Endpoints 1" }).click()
  const epCard = certSheet.getByRole("region", { name: "nexus.office.example.gov:8443" })
  await epCard.getByRole("button", { name: "Probe now" }).evaluate((el) => {
    const b = el as HTMLButtonElement
    b.focus()
    b.click()
    b.click()
  })
  const probingBtn = epCard.getByRole("button", { name: "Probing…" })
  await expect(probingBtn).toBeDisabled()
  await expect(probingBtn).toHaveAttribute("aria-disabled", "true")
  await expect(probingBtn).toBeFocused()
  await expect(probingBtn.locator('[data-slot="spinner"]')).toBeVisible()
  await expect(probingBtn.locator('[data-slot="spinner"]')).toHaveAttribute("aria-hidden", "true")
  await expect(probingBtn.getByRole("status")).toHaveCount(0)
  await expect.poll(() => cardProbePosts).toBe(1)
  releaseCardProbe!()
  await expect(toast(page, /nexus\.office\.example\.gov:8443 probed:/)).toBeVisible()
  expect(cardProbePosts).toBe(1)
})
