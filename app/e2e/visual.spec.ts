import type { Locator, Page } from "@playwright/test"

import { accountMenu, asRole, cliMode, dialog, expect, expectRefusal, isMobile, nodeSheet, settle, test } from "./fixtures"

/**
 * An edit form in the sheet, with its tab scrolled the one way every run: as
 * little as shows the form's foot, so on a tall screen not at all. Opening it
 * scrolls the tab to it, and how far depends on when layout settles.
 */
async function atRestOver(form: Locator) {
  await form.evaluate((el) => {
    let box = el.parentElement
    while (box && getComputedStyle(box).overflowY !== "auto") box = box.parentElement
    if (!box) return
    box.scrollTop = Math.max(0, el.getBoundingClientRect().bottom - box.getBoundingClientRect().top + box.scrollTop - box.clientHeight)
  })
}

/**
 * Protect's network map, once its scene has drawn or fallen back to the list,
 * and its canvas to mask: a software renderer's pixels differ from host to
 * host, so the picture is checked by what it drew (`network-view.spec.ts`)
 * and only the page around it here. Nothing on a page without the map.
 */
async function sceneMask(page: Page) {
  const map = page.locator("[data-slot=card][data-state]")
  if (await map.count()) await expect(map).not.toHaveAttribute("data-state", "loading")
  return [map.locator("canvas")]
}

/**
 * What the console looks like, page by page and overlay by overlay, in every
 * project. The baselines under `e2e/__screenshots__/` are the reference for
 * review; a run fails when a screen drifts from them. After an intended change,
 * refresh them with `e2e/docker.sh --update-snapshots=changed`, in the image
 * they were recorded in, and review the diff.
 */
test.describe("screens @visual", () => {
  const PAGES = [
    ["login", "/login"],
    ["overview", "/overview"],
    ["discover", "/discover"],
    ["discover-agent", "/discover/agent"],
    ["defence", "/defence"],
    ["defence-protections", "/defence/protections"],
    ["defence-nodes", "/defence/nodes"],
    ["protect", "/network"],
    ["realms", "/network/realms"],
    ["realm-office", "/network/realms/office"],
    ["realm-field", "/network/realms/field"],
    ["nodes", "/network/nodes"],
    ["renewals", "/network/renewals"],
    ["agent", "/defence/agent"],
    ["agent-runs", "/defence/agent?tab=runs"],
    ["agent-setup", "/defence/agent?tab=setup"],
    ["telemetry", "/network/telemetry"],
    ["telemetry-office", "/network/telemetry?realm=office"],
    ["access", "/network/access"],
    ["policies", "/network/policies"],
    ["jit", "/network/jit"],
    ["data", "/data"],
    ["data-buckets", "/data/buckets"],
    ["data-explorer", "/data/explorer"],
    ["data-policies", "/data/policies"],
    ["data-audit", "/data/audit"],
    ["inventory", "/discover/inventory"],
    ["inventory-algorithms", "/discover/inventory?tab=algorithms"],
    ["inventory-observers", "/discover/inventory?tab=observers"],
    ["inventory-empty", "/discover/inventory?realm=lab"],
    ["plan", "/discover/plan?realm=office"],
    ["endpoints", "/discover/endpoints"],
    ["reports", "/discover/reports?realm=office"],
    ["manage", "/manage"],
    ["people", "/manage/people"],
    ["person", "/manage/people/0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0002"],
    ["person-locked", "/manage/people/0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0003"],
    ["certificates", "/manage/certificates"],
    ["authorities", "/manage/authorities"],
    ["integrations", "/manage/integrations"],
    ["activity", "/manage/activity"],
    ["audit", "/audit"],
    ["audit-tests", "/audit/tests"],
    ["audit-controls", "/audit/controls"],
    ["audit-evidence", "/audit/evidence"],
    ["audit-reviews", "/audit/reviews"],
    ["audits", "/audit/audits"],
    ["audit-workspace", "/audit/audits/5f1c0a2e-0000-4000-8000-00000000c001"],
    ["deployment", "/deployment"],
    ["settings", "/settings"],
    ["settings-general", "/settings?section=general"],
    ["login-error", "/login?error=expired"],
    [
      "agent-link",
      "/oauth/authorize?response_type=code&client_id=guardian-sa-agt03e4f&redirect_uri=https%3A%2F%2Fclaude.ai%2Fapi%2Fmcp%2Fauth_callback&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256&state=s",
    ],
  ] as const

  for (const [name, path] of PAGES) {
    test(name, async ({ page }) => {
      await page.goto(path)
      // The Overview and Discover read their records after the fleet: every summary in, before the picture.
      await expect(page.getByRole("status").filter({ hasText: /^(Loading|Querying|Calculating) / })).toHaveCount(0)
      const mask = await sceneMask(page)
      await settle(page)
      await expect(page).toHaveScreenshot(`${name}.png`, { fullPage: true, mask })
    })
  }

  test("readiness report", async ({ page }) => {
    await page.goto("/discover/reports/readiness?realm=office")
    await expect(page.getByRole("status").filter({ hasText: /^Preparing / })).toHaveCount(0)
    await settle(page)
    // Each read is a new report: its id is its own every time.
    await expect(page).toHaveScreenshot("readiness-report.png", { fullPage: true, mask: [page.locator("[data-report-id]")] })
  })

  test("finding sheet", async ({ page }) => {
    await page.goto("/defence/agent?finding=office%3A7a1c2a5e-0000-4000-8000-000000000001")
    const sheet = dialog(page, "Port scan of the office subnet from ws-ops-02")
    await expect(sheet).toBeVisible()
    await settle(page)
    await expect(sheet).toHaveScreenshot("finding-sheet.png")
  })

  test("node sheet", async ({ page }) => {
    await page.goto("/network/nodes?filter=expiring")
    await page.getByRole("button", { name: "Open rugged-04" }).click()
    const sheet = nodeSheet(page, "rugged-04")
    await expect(sheet).toBeVisible()
    await settle(page)
    // The sheet alone: the rows behind it show through a blur, and their hover
    // and focus states race the capture.
    await expect(sheet).toHaveScreenshot("node-sheet.png")
  })

  for (const [tab, file] of [
    ["Telemetry", "metrics"],
    ["Flows", "flows"],
    ["Access", "access"],
    ["Renewals", "renewals"],
  ] as const) {
    test(`node sheet · ${tab}`, async ({ page }) => {
      await page.goto("/network/telemetry")
      await page.getByRole("button", { name: "Open genesis-1" }).click()
      const sheet = nodeSheet(page, "genesis-1")
      // At rest before the tab is pressed: a press on a sheet still sliding in
      // is retried, and each retry scrolls the tab strip a different way.
      await expect(sheet).not.toHaveAttribute("data-starting-style")
      await settle(page)
      await sheet.getByRole("tab", { name: tab }).click()
      await settle(page)
      await expect(sheet).toHaveScreenshot(`node-telemetry-${file}.png`)
    })
  }

  test("inventory sheet and exports", async ({ page }) => {
    await page.goto("/discover/inventory?q=10.20.0.12")
    await page.getByRole("button", { name: /^Open 10\.20\.0\.12:5432/ }).click()
    const sheet = dialog(page, "10.20.0.12:5432")
    await expect(sheet).toContainText("Observed by")
    // Its step, once the plan it reads beside the pair is in.
    await expect(sheet.getByRole("region", { name: "Remediation" })).toContainText(/Step \d+ of \d+/)
    await settle(page)
    await expect(sheet).toHaveScreenshot("inventory-sheet.png")
    await page.keyboard.press("Escape")
    await page.getByRole("button", { name: "Export" }).click()
    await expect(page.getByRole("menu")).toBeVisible()
    await settle(page)
    await expect(page.getByRole("menu")).toHaveScreenshot("inventory-export.png")
  })

  test("certificate sheet and revoke", async ({ page }) => {
    await page.goto("/manage/certificates")
    await page.getByRole("searchbox", { name: "Search certificates" }).fill("intranet.office.example.gov")
    await page.getByRole("button", { name: /^Open intranet\.office\.example\.gov/ }).click()
    const sheet = page.locator("[data-slot=sheet-content]")
    await expect(sheet).toContainText("Public key pin")
    // At rest before anything in it is pressed: a press on a sheet still sliding in is retried.
    await expect(sheet).not.toHaveAttribute("data-starting-style")
    await settle(page)
    await expect(sheet).toHaveScreenshot("certificate-sheet.png")
    await sheet.getByRole("button", { name: "Revoke" }).click()
    const revoke = dialog(page, "Revoke intranet.office.example.gov?")
    await expect(revoke).toContainText("Revocation cannot be undone.")
    await settle(page)
    await expect(revoke).toHaveScreenshot("certificate-revoke.png")
  })

  test("a test's sheet", async ({ page }) => {
    await page.goto("/audit/tests?test=everyone-has-an-authenticator")
    const sheet = page.locator("[data-slot=sheet-content]")
    await expect(sheet).toContainText("No authenticator configured")
    await expect(sheet.getByRole("list", { name: "Exceptions" })).toBeVisible()
    await settle(page)
    await expect(sheet).toHaveScreenshot("audit-test-sheet.png")
  })

  test("a requirement's sheet", async ({ page }) => {
    await page.goto("/audit/controls?framework=soc2&control=CC6.3")
    const sheet = page.locator("[data-slot=sheet-content]")
    await expect(sheet.getByRole("list", { name: "Evidence" })).toBeVisible()
    await settle(page)
    await expect(sheet).toHaveScreenshot("audit-control-sheet.png")
  })

  test("an evidence pack, reviewed", async ({ page }) => {
    await page.goto("/audit/evidence")
    await page.getByRole("button", { name: "Build evidence pack" }).click()
    const form = dialog(page, "Build evidence pack")
    await form.getByRole("button", { name: "Next" }).click()
    await form.getByLabel("From").fill("2026-01-01")
    await form.getByLabel("To", { exact: true }).fill("2026-06-30")
    await form.getByRole("button", { name: "Next" }).click()
    await expect(form.getByRole("link", { name: "Build and download pack" })).toBeVisible()
    await settle(page)
    await expect(form).toHaveScreenshot("audit-pack.png")
  })

  test("closing an audit", async ({ page }) => {
    await page.goto("/audit/audits/5f1c0a2e-0000-4000-8000-00000000c001")
    await page.getByRole("button", { name: "Close audit" }).click()
    const confirm = dialog(page, "Close SOC 2 Type II · FY2026?")
    await expect(confirm).toContainText("A closed audit cannot be opened again.")
    await settle(page)
    await expect(confirm).toHaveScreenshot("audit-close.png")
  })

  test("an outside auditor's console", async ({ page }) => {
    await asRole(page, "external-auditor")
    await page.goto("/audit/audits/5f1c0a2e-0000-4000-8000-00000000c001")
    await expect(page.getByRole("heading", { level: 1, name: "SOC 2 Type II · FY2026" })).toBeVisible()
    await settle(page)
    await expect(page).toHaveScreenshot("outside-audit.png", { fullPage: true })
  })

  test("a person's role, in place @desktop", async ({ page }) => {
    test.skip(isMobile(page), "a phone's list opens the person, where the edit is the same")
    await page.goto("/manage/people")
    const row = page.getByRole("row", { name: "s.ibarra", exact: true })
    await row.getByRole("button", { name: "Edit s.ibarra’s role" }).click()
    await expect(row.getByRole("form", { name: "Edit s.ibarra’s role" })).toBeVisible()
    await settle(page)
    await expect(page.locator("main [data-slot=card]")).toHaveScreenshot("people-role.png")
  })

  test("create account and its temporary password", async ({ page }) => {
    await page.goto("/manage/people")
    await page.getByRole("button", { name: "Create account" }).click()
    const form = dialog(page, "Create account")
    await expect(form).not.toHaveAttribute("data-starting-style")
    await form.getByRole("button", { name: "Next" }).click()
    await expect(form.getByRole("alert")).toBeVisible()
    await settle(page)
    await expect(form).toHaveScreenshot("account-person.png")
    await form.getByLabel("Username").fill("a.kim")
    await form.getByLabel("First name").fill("Ari")
    await form.getByLabel("Last name").fill("Kim")
    await form.getByRole("button", { name: "Next" }).click()
    await form.getByRole("button", { name: "Next" }).click()
    await form.getByRole("button", { name: "Create account" }).click()
    const shown = dialog(page, "Temporary password for a.kim")
    await expect(shown).toContainText("Pending setup")
    await settle(page)
    await expect(shown).toHaveScreenshot("account-password.png")
  })

  test("certificate issued", async ({ page }) => {
    await page.goto("/manage/certificates")
    await page.getByRole("button", { name: "Issue certificate" }).click()
    const issue = dialog(page, "Issue certificate")
    await issue.getByLabel("Or paste the request").fill("-----BEGIN CERTIFICATE REQUEST-----\nMIIB\n-----END CERTIFICATE REQUEST-----\n")
    await expect(issue.getByText(/^Signature verified\./)).toBeVisible()
    for (let i = 0; i < 3; i++) await issue.getByRole("button", { name: "Next" }).click()
    await issue.getByRole("button", { name: "Issue certificate" }).click()
    const done = dialog(page, "Certificate issued")
    await expect(done).toContainText("Recorded in the certificate log.")
    await settle(page)
    await expect(done).toHaveScreenshot("certificate-issued.png")
  })

  test("issue certificate", async ({ page }) => {
    await page.goto("/manage/certificates")
    await page.getByRole("button", { name: "Issue certificate" }).click()
    const issue = dialog(page, "Issue certificate")
    await expect(issue).toContainText("Upload a signing request")
    await settle(page)
    await expect(issue).toHaveScreenshot("certificate-issue.png")
  })

  test("commission and manifest", async ({ page }) => {
    await page.goto("/network/nodes")
    await page.getByRole("button", { name: "Commission node" }).click()
    const form = dialog(page, "Commission node")
    await settle(page)
    await expect(page).toHaveScreenshot("commission.png")
    await form.getByRole("button", { name: "Next" }).click()
    await form.getByLabel("Name").fill("gateway-3")
    await settle(page)
    await expect(form).toHaveScreenshot("commission-identity.png")
    await form.getByRole("button", { name: "Next" }).click()
    await expect(form.getByRole("checkbox", { name: "Observe traffic" })).toBeChecked()
    await settle(page)
    await expect(form).toHaveScreenshot("commission-options.png")
    await form.getByRole("button", { name: "Next" }).click()
    await settle(page)
    await expect(form).toHaveScreenshot("commission-review.png")
    await form.getByRole("button", { name: "Commission and sign" }).click()
    await expect(dialog(page, "gateway-3 commissioned")).toBeVisible()
    await settle(page)
    await expect(page).toHaveScreenshot("manifest.png")
  })

  test("block", async ({ page }) => {
    await page.goto("/network/nodes")
    await page.getByRole("button", { name: "Open ws-ops-02" }).click()
    await nodeSheet(page, "ws-ops-02").getByRole("tab", { name: "Access" }).click()
    await nodeSheet(page, "ws-ops-02").getByRole("button", { name: "Block node", exact: true }).click()
    const block = dialog(page, "Block ws-ops-02?")
    await block.getByLabel("Reason").fill("Laptop left in a taxi")
    await settle(page)
    await expect(block).toHaveScreenshot("block.png")
  })

  test("compartments", async ({ page }) => {
    await page.goto("/network/nodes")
    await page.getByRole("button", { name: "Open ws-ops-02" }).click()
    const sheet = nodeSheet(page, "ws-ops-02")
    await sheet.getByRole("button", { name: "Edit compartments" }).click()
    const move = sheet.getByRole("form", { name: "Edit compartments" })
    await move.getByLabel("Compartments", { exact: true }).fill("office, finance")
    await settle(page)
    await atRestOver(move)
    await expect(sheet).toHaveScreenshot("compartments.png")
  })

  test("networks", async ({ page }) => {
    await page.goto("/network/nodes")
    await page.getByRole("button", { name: "Open gateway-1" }).click()
    const sheet = nodeSheet(page, "gateway-1")
    await sheet.getByRole("button", { name: "Edit networks" }).click()
    const serve = sheet.getByRole("form", { name: "Edit networks" })
    await expect(serve.getByLabel("Serve")).toHaveValue("192.168.20.0/24")
    await serve.getByLabel("Serve").fill("eth1, lan0@finance")
    await settle(page)
    await atRestOver(serve)
    await expect(sheet).toHaveScreenshot("networks.png")
  })

  test("control credential", async ({ page }) => {
    await cliMode(page)
    await page.goto("/network/realms/office")
    const cli = page.locator("[data-slot=card]").filter({ has: page.getByText("Control from the CLI", { exact: true }) })
    await settle(page)
    await expect(cli).toHaveScreenshot("control-from-cli.png")
    await cli.getByRole("button", { name: "Issue control credential" }).click()
    const form = dialog(page, "Control credential for office")
    await form.getByRole("checkbox", { name: "Block" }).check()
    await settle(page)
    await expect(form).toHaveScreenshot("control-credential.png")
    await form.getByRole("button", { name: "Next" }).click()
    await form.getByRole("button", { name: "Next" }).click()
    await settle(page)
    await expect(form).toHaveScreenshot("control-credential-review.png")
    await form.getByRole("button", { name: "Issue credential" }).click()
    const shown = dialog(page, "Control credential issued for office")
    await expect(shown).toBeVisible()
    await settle(page)
    await expect(shown).toHaveScreenshot("control-credential-issued.png")
  })

  test("revoke", async ({ page }) => {
    await page.goto("/network/nodes")
    await page.getByRole("button", { name: "Open ws-ops-03" }).click()
    const sheet = nodeSheet(page, "ws-ops-03")
    await expect(sheet).not.toHaveAttribute("data-starting-style")
    await settle(page)
    await sheet.getByRole("button", { name: "Revoke" }).click()
    const revoke = dialog(page, "Revoke ws-ops-03?")
    await expect(revoke).not.toHaveAttribute("data-starting-style")
    await settle(page)
    await revoke.getByLabel(/to confirm/).fill("ws-ops-03")
    await settle(page)
    // The dialog alone: it opens over the node sheet over the page, and what
    // shows through two blurs races the capture.
    await expect(revoke).toHaveScreenshot("revoke.png")
  })

  test("new sub-realm", async ({ page }) => {
    await page.goto("/network/realms")
    await page.getByRole("button", { name: "New sub-realm" }).click()
    const form = dialog(page, "New sub-realm")
    await form.getByLabel("Name", { exact: true }).fill("depot")
    await form.getByRole("button", { name: "Next" }).click()
    await form.getByLabel("Address range", { exact: true }).fill("10.40.0.7/24")
    await form.getByRole("button", { name: "Next" }).click()
    await expect(form.getByRole("alert")).toBeVisible()
    await settle(page)
    await expect(page).toHaveScreenshot("new-sub-realm.png")
  })

  test("palette", async ({ page }) => {
    await page.goto("/overview")
    await expect(page.getByRole("status").filter({ hasText: /^Loading / })).toHaveCount(0)
    await page.getByRole("button", { name: "Search or jump to" }).click()
    const palette = dialog(page, "Search or jump to")
    await expect(palette).not.toHaveAttribute("data-starting-style")
    await settle(page)
    await palette.getByRole("combobox").fill("fi")
    await expect(palette.getByRole("option").first()).toHaveAttribute("aria-selected", "true")
    await settle(page)
    await expect(page).toHaveScreenshot("palette.png")
  })

  test("a read that failed", async ({ page }) => {
    expectRefusal(page, 503)
    await page.route("**/api/guardian/accounts", (route) => route.fulfill({ status: 503, json: { message: "Keycloak is unreachable." } }))
    await page.goto("/manage/people")
    await expect(page.getByRole("alert").filter({ hasText: "Accounts could not be loaded" })).toContainText("HTTP 503")
    await settle(page)
    await expect(page).toHaveScreenshot("read-error.png", { fullPage: true })
  })

  test("navigation", async ({ page }) => {
    await page.goto("/overview")
    await expect(page.getByRole("status").filter({ hasText: /^Loading / })).toHaveCount(0)
    await accountMenu(page)
    await settle(page)
    await expect(page).toHaveScreenshot("user-menu.png")
  })

  test("collapsed sidebar @desktop", async ({ page }) => {
    test.skip(isMobile(page), "a phone has no pinned sidebar")
    await page.goto("/network")
    await page.locator("[data-slot=sidebar-trigger]").click()
    await expect(page.locator("[data-slot=sidebar][data-state]")).toHaveAttribute("data-state", "collapsed")
    const mask = await sceneMask(page)
    await settle(page)
    await expect(page).toHaveScreenshot("sidebar-collapsed.png", { mask })
  })
})
