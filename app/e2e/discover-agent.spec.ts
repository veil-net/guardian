import type { Page } from "@playwright/test"

import { asRole, dialog, expect, test } from "./fixtures"

/**
 * Discover's plan and report with an AI agent's analysis. In the fixtures
 * r.okafor's agent wrote one for field's plan (over its first three steps),
 * and sections for field's report and every realm's; office has none, so it
 * shows the computed plan and report, and an admin the way to set one up.
 */

const banner = (page: Page) => page.getByRole("note", { name: "The AI agent's analysis" })
const steps = (page: Page) => page.getByRole("region", { name: "Steps" })
const ordered = (page: Page) => steps(page).getByRole("list", { name: "In the agent's order" })
const card = (page: Page) => page.getByRole("region", { name: "Readiness report", exact: true })
const SETUP = "/protect/agent?tab=setup&task=quantum-safety"

test.describe("the plan with the agent's analysis", () => {
  test("shows the agent's order first, with when it wrote it, and the computed plan one click away", async ({
    page,
    expectAccessible,
  }) => {
    await page.goto("/discover/plan?realm=field")
    await expect(banner(page)).toContainText("With the AI agent's analysis, written 21 Sep 06:02")
    await expect(page.getByRole("heading", { name: "Summary · AI agent" })).toBeVisible()
    await expect(page.getByText(/^Two changes carry all of the exposure/)).toBeVisible()

    // The steps it named, in its order (not the computed one), each with who, by when, why and its sources.
    const items = ordered(page).locator(":scope > li")
    await expect(items).toHaveCount(2)
    await expect(items.nth(0)).toContainText("Upgrade mail.example.gov:443 to TLS 1.3")
    await expect(items.nth(0)).toContainText("Field IT")
    await expect(items.nth(0)).toContainText("by 28 Feb 2027")
    await expect(items.nth(0)).toContainText("Field TLS")
    await expect(items.nth(0).getByRole("link", { name: /^vendor\.example\/releases\/4\.2/ })).toHaveAttribute("target", "_blank")
    await expect(items.nth(1)).toContainText("Replace the WireGuard tunnel")
    await expect(items.nth(1)).toContainText("Field team")
    await expect(items.nth(1)).toContainText("Blocked: The vendor has no post-quantum IKE yet.")
    // Both are field's own steps: nothing is left out.
    await expect(steps(page).getByRole("heading", { name: /^Not in the agent's analysis/ })).toHaveCount(0)
    // No setup card where an agent already writes the plan.
    await expect(page.getByRole("heading", { name: "Keep this plan current with an AI agent" })).toHaveCount(0)
    await expectAccessible()

    await banner(page).getByRole("button", { name: "Show the computed plan" }).click()
    await expect(banner(page)).toContainText("The computed plan; the agent's is from 21 Sep 06:02")
    await expect(ordered(page)).toHaveCount(0)
    await expect(page.getByRole("heading", { name: "Summary · AI agent" })).toHaveCount(0)
    await expect(steps(page).getByRole("heading", { level: 3 }).first()).toHaveText(/^(Exposed now|Harvest now, decrypt later)/)

    await banner(page).getByRole("button", { name: "Show the agent's analysis" }).click()
    await expect(ordered(page)).toBeVisible()
  })

  test("across realms, what the agent named comes first and the rest keeps the computed order", async ({ page }) => {
    await page.goto("/discover/plan?realm=all")
    await expect(banner(page)).toContainText("With the AI agent's analysis")
    await expect(ordered(page).locator(":scope > li")).toHaveCount(2)
    const rest = steps(page).getByRole("list", { name: /^Not in the agent's analysis/ })
    // office's fifteen changes, each naming its realm, none ordered by the agent.
    await expect(rest.locator(":scope > li").filter({ hasText: "· office" })).toHaveCount(15)
  })

  test("an auditor reads the analysis too", async ({ page }) => {
    await asRole(page, "auditor")
    await page.goto("/discover/plan?realm=field")
    await expect(banner(page)).toBeVisible()
    await expect(ordered(page)).toBeVisible()
  })

  test("without one, an admin is offered the agent with the plan's task, and others are not", async ({ page }) => {
    await page.goto("/discover/plan?realm=office")
    await expect(steps(page)).toBeVisible()
    await expect(banner(page)).toHaveCount(0)
    await expect(page.getByRole("heading", { name: "Keep this plan current with an AI agent" })).toBeVisible()
    await page.getByRole("link", { name: "Set up the agent" }).click()
    // The realm scope goes along, as every link in the console takes it.
    await expect(page).toHaveURL(/\/protect\/agent\?tab=setup&realm=office&task=quantum-safety$/)
    await expect(page.getByRole("tab", { name: "Setup" })).toHaveAttribute("aria-selected", "true")

    for (const role of ["auditor", "manager"] as const) {
      await asRole(page, role)
      await page.goto("/discover/plan?realm=office")
      await expect(steps(page)).toBeVisible()
      await expect(page.getByRole("heading", { name: "Keep this plan current with an AI agent" })).toHaveCount(0)
    }
  })

  test("a manager sent to set it up from Discover is still offered hunting alone", async ({ page }) => {
    await asRole(page, "scoped-manager")
    await page.goto(SETUP)
    await page.getByRole("list", { name: "Setup" }).getByRole("button", { name: "Turn on the agent" }).click()
    const wizard = dialog(page, "Turn on the AI agent")
    await expect(wizard.getByRole("checkbox", { name: /^Intrusion hunting/ })).toBeChecked()
    await expect(wizard.getByRole("checkbox", { name: /^Quantum-safety/ })).not.toBeChecked()
    await expect(wizard.getByRole("checkbox", { name: /^Quantum-safety/ })).toBeDisabled()
  })
})

test.describe("the report with the agent's analysis", () => {
  test("the card carries the agent's sections beside the choices, labelled as its own", async ({ page }) => {
    await page.goto("/discover/reports?realm=field")
    const analysis = card(page).getByRole("region", { name: "The AI agent's analysis" })
    await expect(analysis).toContainText("Written by the AI agent on 21 Sep 2026")
    for (const heading of ["Summary.", "What changed.", "Top risks.", "Recommendations."])
      await expect(analysis.getByRole("heading", { name: heading })).toBeVisible()
    await expect(analysis).toContainText("plan the tunnel's replacement with the field team")
    await expect(card(page).getByRole("heading", { name: "Add a written analysis" })).toHaveCount(0)
  })

  test("every realm's report carries the agent's sections, and how much changed since", async ({ page }) => {
    await page.goto("/discover/reports?realm=all")
    const analysis = card(page).getByRole("region", { name: "The AI agent's analysis" })
    await expect(analysis).toContainText("Written by the AI agent on 21 Sep 2026")
    await expect(analysis).toContainText(/\d+ services? changed since it was written/)
  })

  test("without one, an admin is offered the agent; an auditor sees the computed report alone", async ({ page }) => {
    await page.goto("/discover/reports?realm=office")
    await expect(card(page).getByRole("heading", { name: "Add a written analysis" })).toBeVisible()
    await expect(card(page).getByRole("link", { name: "Set up the agent" })).toHaveAttribute("href", SETUP)
    await expect(card(page).getByRole("region", { name: "The AI agent's analysis" })).toHaveCount(0)

    await asRole(page, "auditor")
    await page.goto("/discover/reports?realm=office")
    await expect(card(page).getByRole("link", { name: "Open report" })).toBeVisible()
    await expect(card(page).getByRole("heading", { name: "Add a written analysis" })).toHaveCount(0)
  })

  test("the document carries the agent's sections in its summary, beside the computed figures", async ({ page }) => {
    await page.goto("/discover/reports/readiness?realm=field")
    const doc = page.getByRole("article", { name: "Readiness report" })
    const analysis = doc.getByRole("region", { name: "The AI agent's analysis" })
    await expect(analysis).toContainText("Written by the AI agent on 21 Sep 2026")
    await expect(analysis.getByRole("heading", { level: 4, name: "Top risks." })).toBeVisible()
    // The computed figures stay as they are.
    await expect(doc.getByRole("group", { name: "Figures" })).toBeVisible()

    await page.goto("/discover/reports/readiness?realm=office")
    await expect(doc.getByRole("group", { name: "Figures" })).toBeVisible()
    await expect(doc.getByRole("region", { name: "The AI agent's analysis" })).toHaveCount(0)
  })
})
