import { accountMenu, asRole, cliMode, commissionToReview, dialog, expect, expectNoOverlay, expectRefusal, isMobile, nodeSheet, settle, test } from "./fixtures"

/**
 * Accessibility of what only appears on demand — sheets, dialogs, menus — which
 * the route sweep never sees. Scoped to the overlay, since what sits behind it
 * is inert and already covered.
 */
test.describe("overlays @a11y", () => {
  test("the node sheet, tab by tab", async ({ page, expectAccessible }) => {
    await page.goto("/protect/nodes?filter=expiring")
    await page.getByRole("button", { name: "Open rugged-04" }).click()
    const sheet = nodeSheet(page, "rugged-04")
    await expect(sheet).toBeVisible()
    await expectAccessible("[data-slot=sheet-content]")
    for (const tab of ["Telemetry", "Flows", "Access", "Renewals"]) {
      await sheet.getByRole("tab", { name: tab }).click()
      await expect(sheet.getByRole("tab", { name: tab })).toHaveAttribute("aria-selected", "true")
      await expectAccessible("[data-slot=sheet-content]")
    }
  })

  test("handing a node on, in the sheet", async ({ page, expectAccessible }) => {
    await page.goto("/protect/nodes")
    await page.getByRole("button", { name: "Open gateway-1" }).click()
    const sheet = nodeSheet(page, "gateway-1")
    // The pencil as a person reaches it: the sheet in place, its owner read and
    // named. A click while it settled once opened the tip beside Compartments instead.
    await expect(sheet.getByRole("region", { name: "gateway-1 details" })).toContainText("Rhea Okafor")
    await settle(page)
    await sheet.getByRole("button", { name: "Edit owner of gateway-1" }).click()
    await expect(sheet.getByRole("form", { name: "Edit owner of gateway-1" }).getByRole("combobox", { name: "Owner" })).toBeVisible()
    await expectAccessible("[data-slot=sheet-content]")
  })

  test("commissioning an observer, from Discover", async ({ page, expectAccessible }) => {
    await page.goto("/discover/observers")
    await page.getByRole("button", { name: "Commission observer" }).click()
    await expect(dialog(page, "Commission observer")).toBeVisible()
    await expectAccessible("[data-slot=dialog-content]")
  })

  test("commissioning and its manifest", async ({ page, expectAccessible }) => {
    await page.goto("/protect/nodes")
    await page.getByRole("button", { name: "Commission node" }).click()
    const form = dialog(page, "Commission node")
    await expectAccessible("[data-slot=dialog-content]")
    await form.getByRole("button", { name: "Next" }).click()
    await form.getByRole("button", { name: "Next" }).click()
    await expect(form.getByRole("alert")).toBeVisible()
    await expectAccessible("[data-slot=dialog-content]")

    await form.getByRole("button", { name: "Back", exact: true }).click()
    await commissionToReview(form, "gateway-3")
    await expectAccessible("[data-slot=dialog-content]")
    await form.getByRole("button", { name: "Commission and sign" }).click()
    await expect(dialog(page, "gateway-3 commissioned")).toBeVisible()
    await expectAccessible("[data-slot=dialog-content]")
  })

  test("revoking", async ({ page, expectAccessible }) => {
    await page.goto("/protect/nodes")
    await page.getByRole("button", { name: "Open gateway-1" }).click()
    await nodeSheet(page, "gateway-1").getByRole("button", { name: "Revoke" }).click()
    await expect(dialog(page, "Revoke gateway-1?")).toBeVisible()
    await expectAccessible("[data-slot=dialog-content]")
  })

  test("blocking and unblocking", async ({ page, expectAccessible }) => {
    await page.goto("/protect/nodes")
    await page.getByRole("button", { name: "Open gateway-1" }).click()
    await nodeSheet(page, "gateway-1").getByRole("tab", { name: "Access" }).click()
    await nodeSheet(page, "gateway-1").getByRole("button", { name: "Block node", exact: true }).click()
    const form = dialog(page, "Block gateway-1?")
    await form.getByRole("button", { name: "Block gateway-1" }).click()
    await expect(form.getByRole("alert")).toBeVisible()
    await expectAccessible("[data-slot=dialog-content]")
    await page.keyboard.press("Escape")

    await page.goto("/protect/realms/field")
    await page.getByRole("button", { name: "Unblock" }).click()
    await expect(dialog(page, "Unblock rugged-05?")).toBeVisible()
    await expectAccessible("[data-slot=dialog-content]")
  })

  test("moving compartments and setting networks, in the sheet", async ({ page, expectAccessible }) => {
    await page.goto("/protect/nodes")
    await page.getByRole("button", { name: "Open gateway-1" }).click()
    const sheet = nodeSheet(page, "gateway-1")
    await sheet.getByRole("button", { name: "Edit compartments" }).click()
    const move = sheet.getByRole("form", { name: "Edit compartments" })
    await move.getByLabel("Compartments", { exact: true }).fill("has space")
    await move.getByRole("button", { name: "Move" }).click()
    await expect(move.getByRole("alert")).toBeVisible()
    await expectAccessible("[data-slot=sheet-content]")
    await move.getByRole("button", { name: "Cancel" }).click()

    await sheet.getByRole("button", { name: "Edit networks" }).click()
    const serve = sheet.getByRole("form", { name: "Edit networks" })
    expectRefusal(page, 409)
    await serve.getByLabel("Serve").fill("10.99.0.0/24")
    await serve.getByRole("button", { name: "Serve these" }).click()
    await expect(serve.getByRole("alert")).toBeVisible()
    await expectAccessible("[data-slot=sheet-content]")
  })

  test("issuing a control credential, with console control off", async ({ page, expectAccessible }) => {
    await cliMode(page)
    await page.goto("/protect/realms/office")
    await page.getByRole("button", { name: "Issue control credential" }).click()
    const form = dialog(page, "Control credential for office")
    await form.getByRole("button", { name: "Next" }).click()
    await expect(form.getByRole("alert")).toBeVisible()
    await expectAccessible("[data-slot=dialog-content]")

    await form.getByRole("checkbox", { name: "Networks" }).check()
    await form.getByRole("button", { name: "Next" }).click()
    await form.getByRole("button", { name: "Next" }).click()
    await expectAccessible("[data-slot=dialog-content]")
    await form.getByRole("button", { name: "Issue credential" }).click()
    await expect(dialog(page, "Control credential issued for office")).toBeVisible()
    await expectAccessible("[data-slot=dialog-content]")
  })

  test("creating an account and its temporary password", async ({ page, expectAccessible }) => {
    await page.goto("/manage/people")
    await page.getByRole("button", { name: "Create account" }).click()
    const form = dialog(page, "Create account")
    await form.getByRole("button", { name: "Next" }).click()
    await expect(form.getByRole("alert")).toBeVisible()
    await expectAccessible("[data-slot=dialog-content]")

    await form.getByLabel("Username").fill("a.kim")
    await form.getByLabel("First name").fill("Ari")
    await form.getByLabel("Last name").fill("Kim")
    await form.getByRole("button", { name: "Next" }).click()
    await expectAccessible("[data-slot=dialog-content]")
    await form.getByRole("button", { name: "Next" }).click()
    await expectAccessible("[data-slot=dialog-content]")
    await form.getByRole("button", { name: "Create account" }).click()
    await expect(dialog(page, "Temporary password for a.kim")).toBeVisible()
    await expectAccessible("[data-slot=dialog-content]")
  })

  test("minting, renaming and archiving", async ({ page, expectAccessible }) => {
    await page.goto("/protect/realms")
    await page.getByRole("button", { name: "New sub-realm" }).click()
    const mint = dialog(page, "New sub-realm")
    await expect(mint).toBeVisible()
    await expectAccessible("[data-slot=dialog-content]")
    await mint.getByLabel("Name", { exact: true }).fill("depot")
    await mint.getByRole("button", { name: "Next" }).click()
    await mint.getByLabel("Address range", { exact: true }).fill("10.40.0.0/24")
    await mint.getByRole("button", { name: "Next" }).click()
    await expectAccessible("[data-slot=dialog-content]")
    // A field's problem, said under it.
    await mint.getByRole("button", { name: "Back", exact: true }).click()
    await mint.getByLabel("Address range", { exact: true }).fill("10.40.0.7/24")
    await mint.getByRole("button", { name: "Next" }).click()
    await expect(mint.getByRole("alert")).toBeVisible()
    await expectAccessible("[data-slot=dialog-content]")
    await page.keyboard.press("Escape")

    // A realm with active nodes: archiving is disabled, with the reason beside it.
    await page.goto("/protect/realms/lab")
    await page.getByRole("button", { name: "Edit name" }).click()
    await expect(page.getByRole("form", { name: "Edit name" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Archive realm" })).toBeDisabled()
    await expectAccessible("main")
    await page.keyboard.press("Escape")

    // One with none: its confirmation.
    await page.goto("/protect/realms")
    await page.getByRole("button", { name: "New sub-realm" }).click()
    await mint.getByLabel("Name", { exact: true }).fill("depot")
    await mint.getByRole("button", { name: "Next" }).click()
    await mint.getByLabel("Address range", { exact: true }).fill("10.40.0.0/24")
    await mint.getByRole("button", { name: "Next" }).click()
    await mint.getByRole("button", { name: "Create sub-realm" }).click()
    await expect(page).toHaveURL(/\/protect\/realms\/depot$/)
    await page.getByRole("button", { name: "Archive realm" }).click()
    await expect(dialog(page, "Archive depot?")).toBeVisible()
    await expectAccessible("[data-slot=dialog-content]")
  })

  test("the readiness report as it prints", async ({ page, expectAccessible }) => {
    await page.goto("/discover/reports/readiness?realm=office")
    await expect(page.getByRole("article", { name: "Readiness report" })).toBeVisible()
    await page.emulateMedia({ media: "print" })
    await expectAccessible("[data-report]")
  })

  test("a service pair's sheet, the filters, and the exports", async ({ page, expectAccessible }) => {
    await page.goto("/discover/inventory?q=10.20.0.12")
    // A phone's filters and scope are sheets over the table: checked as they are drawn there.
    if (isMobile(page)) {
      await page.getByRole("button", { name: /^Filters/ }).click()
      await expect(page.getByRole("checkbox", { name: /^Critical \d+$/ })).toBeVisible()
      await expectAccessible("[data-slot=sheet-content]")
      await dialog(page, "Filters").getByRole("button", { name: /^Show \d+ connections?$/ }).click()
      await expectNoOverlay(page)
      await page.getByRole("button", { name: /^Scope: / }).click()
      await expect(dialog(page, "Scope").getByRole("radio", { name: /^All realms/ })).toBeVisible()
      await expectAccessible("[data-slot=sheet-content]")
      await dialog(page, "Scope").getByRole("button", { name: "Done" }).click()
      await expectNoOverlay(page)
    }
    await page.getByRole("button", { name: /^Open 10\.20\.0\.12:5432/ }).click()
    await expect(dialog(page, "10.20.0.12:5432")).toContainText("Observed by")
    await expectAccessible("[data-slot=sheet-content]")
    await page.keyboard.press("Escape")
    await expectNoOverlay(page)

    await page.getByRole("button", { name: "Export" }).click()
    await expect(page.getByRole("menu")).toBeVisible()
    await expectAccessible("[role=menu]")
  })

  test("a person's role in place, the row's menu, and the change dialogs", async ({ page, expectAccessible }) => {
    if (!isMobile(page)) {
      await page.goto("/manage/people")
      await page.getByRole("row", { name: "m.hale", exact: true }).getByRole("button", { name: "More for m.hale" }).click()
      await expect(page.getByRole("menu")).toBeVisible()
      await expectAccessible("[role=menu]")
      await page.keyboard.press("Escape")
    }

    await page.goto("/manage/people/0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0003")
    const profile = page.getByRole("region", { name: "Profile", exact: true })
    await profile.getByRole("button", { name: "Edit s.ibarra’s role" }).click()
    await expect(profile.getByRole("form", { name: "Edit s.ibarra’s role" })).toBeVisible()
    await expectAccessible("main")
    await page.keyboard.press("Escape")

    await page.getByRole("button", { name: "Disable", exact: true }).click()
    await expect(dialog(page, "Disable s.ibarra?")).toBeVisible()
    await expectAccessible("[data-slot=dialog-content]")
    await page.keyboard.press("Escape")
    await expectNoOverlay(page)

    await page.getByRole("region", { name: "Account actions", exact: true }).getByRole("button", { name: "Delete account…" }).click()
    await expect(dialog(page, "Delete s.ibarra?")).toBeVisible()
    await expectAccessible("[data-slot=dialog-content]")
    await page.keyboard.press("Escape")
    await expectNoOverlay(page)

    // Removing the role says what it takes away before Save.
    await profile.getByRole("button", { name: "Edit s.ibarra’s role" }).click()
    await profile.getByLabel("Role for s.ibarra").selectOption("none")
    await expect(profile.getByRole("button", { name: "Remove role" })).toBeVisible()
    await expectAccessible("main")
  })

  test("a test's sheet and its owner and deadline in place", async ({ page, expectAccessible }) => {
    const title = "No connection uses a NULL cipher or TLS older than 1.2"
    await page.goto("/audit/tests?test=no-weak-transport")
    const sheet = page.locator("[data-slot=sheet-content]")
    await expect(sheet.getByRole("list", { name: "Exceptions" })).toBeVisible()
    await expectAccessible("[data-slot=sheet-content]")
    await sheet.getByRole("button", { name: `Edit owner of ${title}` }).click()
    await expect(sheet.getByRole("form", { name: `Edit owner of ${title}` })).toBeVisible()
    await expectAccessible("[data-slot=sheet-content]")
    await page.keyboard.press("Escape")
    await sheet.getByRole("button", { name: `Edit deadline of ${title}` }).click()
    await expect(sheet.getByRole("form", { name: `Edit deadline of ${title}` })).toBeVisible()
    await expectAccessible("[data-slot=sheet-content]")
  })

  test("a requirement's sheet", async ({ page, expectAccessible }) => {
    await page.goto("/audit/controls?framework=soc2&control=CC6.1")
    await expect(page.locator("[data-slot=sheet-content]").getByRole("list", { name: "Evidence" })).toBeVisible()
    await expectAccessible("[data-slot=sheet-content]")
  })

  test("an evidence pack, step by step, and rotating the keys", async ({ page, expectAccessible }) => {
    await page.goto("/audit/evidence")
    await page.getByRole("button", { name: "Build evidence pack" }).click()
    const form = dialog(page, "Build evidence pack")
    await expectAccessible("[data-slot=dialog-content]")
    await form.getByRole("button", { name: "Next" }).click()
    await expectAccessible("[data-slot=dialog-content]")
    // A problem under its field reads as well as the field.
    await form.getByLabel("From").fill("2026-03-31")
    await form.getByLabel("To", { exact: true }).fill("2026-01-01")
    await form.getByRole("button", { name: "Next" }).click()
    await expect(form.getByText("The end date is before the start date.")).toBeVisible()
    await expectAccessible("[data-slot=dialog-content]")
    await form.getByLabel("To", { exact: true }).fill("2026-03-31")
    await form.getByRole("button", { name: "Next" }).click()
    await expect(form.getByRole("link", { name: "Build and download pack" })).toBeVisible()
    await expectAccessible("[data-slot=dialog-content]")
    await page.keyboard.press("Escape")
    await expectNoOverlay(page)

    await page.getByRole("button", { name: "Rotate keys" }).click()
    await expect(dialog(page, "Rotate signing keys?")).toBeVisible()
    await expectAccessible("[data-slot=dialog-content]")
  })

  test("a review's decision in place, starting one and closing one", async ({ page, expectAccessible }) => {
    await page.goto("/audit/reviews")
    await page.getByRole("button", { name: "Edit decision for j.wren" }).click()
    await expect(page.getByRole("form", { name: "Edit decision for j.wren" })).toBeVisible()
    await expectAccessible("main")
    await page.keyboard.press("Escape")

    await page.getByRole("button", { name: "Start access review" }).click()
    await expect(dialog(page, "Start access review")).toBeVisible()
    await expectAccessible("[data-slot=dialog-content]")
  })

  test("an audit: opening one, answering, removing an auditor, raising a request", async ({ page, expectAccessible }) => {
    await page.goto("/audit/audits")
    await page.getByRole("button", { name: "Create audit" }).click()
    await expect(dialog(page, "Create audit")).toBeVisible()
    await expectAccessible("[data-slot=dialog-content]")
    await page.keyboard.press("Escape")
    await expectNoOverlay(page)

    await page.goto("/audit/audits/5f1c0a2e-0000-4000-8000-00000000c001")
    await page.getByRole("button", { name: "Answer", exact: true }).click()
    await expect(page.getByRole("form", { name: "Edit answer to Break-glass account" })).toBeVisible()
    await expectAccessible("main")
    await page.keyboard.press("Escape")
    await page.getByRole("button", { name: "Remove e.marsh" }).click()
    await expect(dialog(page, /^Remove e\.marsh/)).toBeVisible()
    await expectAccessible("[data-slot=dialog-content]")
    await page.keyboard.press("Escape")
    await expectNoOverlay(page)
    await page.getByRole("button", { name: "Close audit" }).click()
    await expect(dialog(page, /^Close SOC 2 Type II/)).toBeVisible()
    await expectAccessible("[data-slot=dialog-content]")

    await asRole(page, "external-auditor")
    await page.reload()
    await page.getByRole("button", { name: "Raise request" }).click()
    await expect(dialog(page, "Raise request")).toBeVisible()
    await expectAccessible("[data-slot=dialog-content]")
  })

  test("the user menu", async ({ page, expectAccessible }) => {
    await page.goto("/overview")
    await accountMenu(page)
    await expectAccessible("[role=menu]")
  })
})

/**
 * A row that opens a node stays a row, so its cells are read as cells; the
 * keyboard and a screen reader open it through the button on its name.
 */
test("rows that open a node keep their role, and open from their name @a11y", async ({ page }) => {
  for (const [path, node] of [
    ["/protect/nodes", "gateway-1"],
    ["/protect/realms/office", "gateway-1"],
    ["/protect/telemetry", "genesis-1"],
    ["/protect/access?realm=office", "gateway-1"],
    ["/discover/inventory?tab=observers", "gateway-1"],
    ["/discover/inventory?q=10.20.0.12", "10.20.0.12:5432"],
    ["/discover?realm=office", "10.20.0.9:6514"],
    ["/manage/people/0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0002", "bench-3"],
    ["/data", "ws-ops-01"],
    ["/data/buckets", "classified-intel"],
    ["/data/audit", "classified-intel"],
  ] as const) {
    await page.goto(path)
    await expect(page.getByRole("button", { name: `Open ${node}` }).first()).toBeVisible()
    await expect(page.locator("tr[role]"), path).toHaveCount(0)
  }
})
