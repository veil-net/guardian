import type { Page } from "@playwright/test"

import type { ApiAgentPlan } from "@/lib/guardian/api-types"

import { asRole, dialog, expect, expectRefusal, test } from "./fixtures"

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

/**
 * Answers office's agent plan, which the fixtures have none of, as one naming
 * every step of its computed plan in that order, then `change`d: the shape
 * the API answers, over the window and policy the page shows by default.
 */
async function officeAgentPlan(page: Page, change: (plan: ApiAgentPlan) => ApiAgentPlan = (p) => p) {
  let computed = 0
  await page.route("**/api/guardian/realms/office/inventory/plan/agent", async (route) => {
    const url = route
      .request()
      .url()
      .replace(/\/agent$/, "?window=7d&source=all&policy=nist")
    const plan: { steps: { key: string }[] } = await (await route.fetch({ url })).json()
    computed = plan.steps.length
    const steps = plan.steps.map((s, i) => ({
      key: s.key,
      order: i + 1,
      reason: "Named by the test.",
      owner: null,
      targetDate: null,
      guidance: "",
      sources: [],
      group: null,
      blocked: null,
    }))
    await route.fulfill({
      json: {
        plan: change({
          id: "a9e1c2d3-0000-4000-8000-0000000000ff",
          realmId: "office",
          writtenAt: "2026-09-21T06:02:00Z",
          basedOn: "2026-09-17T06:00:00Z",
          window: "7d",
          summary: "Every step, in the computed order.",
          steps,
          writtenBy: "agent-r.okafor",
          changedSince: 0,
        }),
      },
    })
  })
  return () => computed
}

test.describe("the plan with the agent's analysis", () => {
  test("shows the agent's order first, with when it wrote it, and the computed plan one click away", async ({
    page,
    expectAccessible,
  }) => {
    await page.goto("/discover/plan?realm=field")
    await expect(banner(page)).toContainText("With the AI agent's analysis, written 21 Sep 2026")
    // Nothing in field changed since it read the inventory, so the banner says nothing of it.
    await expect(banner(page)).not.toContainText("changed since")
    await expect(page.getByRole("heading", { name: "Summary · AI agent" })).toBeVisible()
    await expect(page.getByText(/^Two changes carry all of the exposure/)).toBeVisible()

    // The steps it named, in its order (not the computed one), each with who, by when, why and its sources.
    const items = ordered(page).locator(":scope > li")
    await expect(items).toHaveCount(2)
    await expect(items.nth(0)).toContainText("Upgrade mail.example.gov:443 to TLS 1.3")
    await expect(items.nth(0)).toContainText("Field IT")
    await expect(items.nth(0)).toContainText("by 28 Feb 2027")
    await expect(items.nth(0)).toContainText("Field TLS")
    await expect(items.nth(0).getByRole("link", { name: /^vendor\.example\/releases\/4\.2/ })).toHaveAttribute(
      "target",
      "_blank"
    )
    await expect(items.nth(1)).toContainText("Replace the WireGuard tunnel")
    await expect(items.nth(1)).toContainText("Field team")
    await expect(items.nth(1)).toContainText("Blocked: The vendor has no post-quantum IKE yet.")
    // Each row's number is its computed step's, which its anchor and every "step N" link name; the order is its place.
    for (const item of [items.nth(0), items.nth(1)]) {
      const anchor = (await item.locator("[id^=step-]").getAttribute("id"))!.slice("step-".length)
      await expect(item.locator("[id^=step-] > span[aria-hidden]").first()).toHaveText(anchor)
    }
    // Both are field's own steps: nothing is left out.
    await expect(steps(page).getByRole("heading", { name: /^Not in the agent's analysis/ })).toHaveCount(0)
    // No setup card where an agent already writes the plan.
    await expect(page.getByRole("heading", { name: "Keep this plan current with an AI agent" })).toHaveCount(0)
    await expectAccessible()

    await banner(page).getByRole("button", { name: "Show the computed plan" }).click()
    await expect(banner(page)).toContainText("The computed plan; the agent's is from 21 Sep 2026")
    await expect(ordered(page)).toHaveCount(0)
    await expect(page.getByRole("heading", { name: "Summary · AI agent" })).toHaveCount(0)
    await expect(steps(page).getByRole("heading", { level: 3 }).first()).toHaveText(
      /^(Exposed now|Harvest now, decrypt later)/
    )

    await banner(page).getByRole("button", { name: "Show the agent's analysis" }).click()
    await expect(ordered(page)).toBeVisible()
  })

  test("across realms, the computed order holds and each analysed realm's steps take its agent's order", async ({
    page,
  }) => {
    await page.goto("/discover/plan?realm=all")
    await expect(banner(page)).toContainText("With the AI agent's analysis")
    // One list: a realm with no analysis keeps its steps where the computed plan puts them, so its
    // urgent ones never fall behind another realm's later ones.
    const list = steps(page).getByRole("list", { name: "By phase across realms, each realm's in its agent's order" })
    const rows = list.locator(":scope > li")
    await expect(rows).toHaveCount(18)
    await expect(steps(page).getByRole("heading", { name: /^Not in the agent's analysis/ })).toHaveCount(0)
    const numbers = await rows.evaluateAll((lis) =>
      lis.map((li) => Number(li.querySelector("[id^=step-]")!.id.slice("step-".length)))
    )
    // Each row's realm, as its link to the inventory names it.
    const realms = await rows.evaluateAll((lis) =>
      lis.map((li) => new URL(li.querySelector<HTMLAnchorElement>("a[href*='realm=']")!.href).searchParams.get("realm"))
    )
    // Every realm without an analysis keeps its steps at their computed places.
    numbers.forEach((n, i) => {
      if (realms[i] !== "field") expect(n).toBe(i + 1)
    })
    // field's two take field's places, in its agent's order (not the computed one).
    const field = numbers.filter((_, i) => realms[i] === "field")
    expect(field).toHaveLength(2)
    expect(field[0]).toBeGreaterThan(field[1])
    expect([...field].sort((x, y) => x - y)).toEqual(
      numbers.map((_, i) => i + 1).filter((_, i) => realms[i] === "field")
    )
    const fieldRows = rows.filter({ hasText: "· field" })
    await expect(fieldRows.nth(0)).toContainText("Upgrade mail.example.gov:443 to TLS 1.3")
    await expect(fieldRows.nth(1)).toContainText("Replace the WireGuard tunnel")
  })

  test("across realms, an agent's order never moves a step out of its phase: no exposed step follows a later one", async ({
    page,
  }) => {
    // office's agent names every step, its last first: later ones ahead of those exposed now.
    await officeAgentPlan(page, (p) => ({
      ...p,
      steps: [...p.steps].reverse().map((s, i) => ({ ...s, order: i + 1 })),
    }))
    await page.goto("/discover/plan?realm=all")
    const rows = steps(page)
      .getByRole("list", { name: "By phase across realms, each realm's in its agent's order" })
      .locator(":scope > li")
    await expect(rows).toHaveCount(18)
    const seen = await rows.evaluateAll((lis) =>
      lis.map((li) => ({
        n: Number(li.querySelector("[id^=step-]")!.id.slice("step-".length)),
        realm: new URL(li.querySelector<HTMLAnchorElement>("a[href*='realm=']")!.href).searchParams.get("realm"),
        now: li.textContent!.includes("Exposed now"),
      }))
    )
    // The computed phase order holds across realms.
    const firstLater = seen.findIndex((r) => !r.now)
    expect(firstLater).toBeGreaterThan(0)
    expect(seen.slice(firstLater).some((r) => r.now)).toBe(false)
    // Inside each realm and phase, office's in its agent's order: the reverse of the computed one.
    for (const now of [true, false]) {
      const office = seen.filter((r) => r.realm === "office" && r.now === now).map((r) => r.n)
      expect(office.length).toBeGreaterThan(1)
      expect(office).toEqual([...office].sort((x, y) => y - x))
    }
    // A step no analysis names says so, at every width: here every step of a realm with none.
    const others = seen.filter((r) => r.realm !== "office" && r.realm !== "field").length
    expect(others).toBeGreaterThan(0)
    const unnamed = rows.filter({ hasText: "Not in the agent's analysis" })
    await expect(unnamed).toHaveCount(others)
    await expect(unnamed.first().getByText("Not in the agent's analysis")).toBeVisible()
  })

  test("written for the NIST plan over its window, it is shown over that plan alone", async ({ page }) => {
    for (const other of ["policy=cnsa", "window=30d"]) {
      await page.goto(`/discover/plan?realm=field&${other}`)
      await expect(steps(page)).toBeVisible()
      await expect(banner(page)).toHaveCount(0)
      await expect(ordered(page)).toHaveCount(0)
      await expect(page.getByRole("heading", { name: "Summary · AI agent" })).toHaveCount(0)
      await expect(steps(page).getByRole("heading", { level: 3 }).first()).toHaveText(
        /^(Exposed now|Harvest now, decrypt later)/
      )
      // It has an analysis, so there is nothing to set up.
      await expect(page.getByRole("heading", { name: "Keep this plan current with an AI agent" })).toHaveCount(0)
    }
  })

  test("a stale analysis says how much changed, and leaves out a step the plan no longer has", async ({ page }) => {
    const computed = await officeAgentPlan(page, (p) => ({
      ...p,
      changedSince: 3,
      steps: [{ ...p.steps[0], key: "server|gone.example.gov:443", order: 0 }, ...p.steps],
    }))
    await page.goto("/discover/plan?realm=office")
    await expect(banner(page)).toContainText("3 services changed since")
    await expect(ordered(page).locator(":scope > li")).toHaveCount(computed())
    await expect(steps(page).getByRole("heading", { name: /^Not in the agent's analysis/ })).toHaveCount(0)
  })

  test("its order keeps what the computed plan marks: a regressed pair and a server already ready", async ({
    page,
  }) => {
    await officeAgentPlan(page)
    await page.goto("/discover/plan?realm=office")
    await expect(ordered(page)).toBeVisible()
    await expect(
      ordered(page)
        .locator(":scope > li")
        .filter({ hasText: /Regressed \d+ \w+/ })
    ).toHaveCount(1)
    await expect(ordered(page).locator(":scope > li").filter({ hasText: "Server ready" })).not.toHaveCount(0)
  })

  test("an auditor reads the analysis too", async ({ page }) => {
    await asRole(page, "auditor")
    await page.goto("/discover/plan?realm=field")
    await expect(banner(page)).toBeVisible()
    await expect(ordered(page)).toBeVisible()
  })

  test("an analysis that cannot be read leaves the computed plan to show at once", async ({ page }) => {
    // A 500 is asked twice more: the first answer fails and the rest are held, so the computed
    // plan shows only if it waits on no retry. The setup card is not offered over a failed read.
    expectRefusal(page, 500)
    let asked = 0
    await page.route("**/api/guardian/realms/office/inventory/plan/agent", async (route) => {
      asked += 1
      if (asked === 1) await route.fulfill({ status: 500, json: { message: "The analysis could not be read." } })
    })
    await page.goto("/discover/plan?realm=office")
    await expect(steps(page)).toBeVisible()
    await expect(banner(page)).toHaveCount(0)
    await expect(page.getByRole("heading", { name: "Keep this plan current with an AI agent" })).toHaveCount(0)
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
    await expect(analysis).toContainText("6 services changed since it was written")
  })

  test("a stale analysis can be left out: the report then opens with the computed figures alone", async ({ page }) => {
    await page.goto("/discover/reports?realm=all")
    const analysis = card(page).getByRole("region", { name: "The AI agent's analysis" })
    const include = analysis.getByRole("switch", { name: "Include the AI agent's analysis" })
    const open = card(page).getByRole("link", { name: "Open report" })
    await expect(include).toBeChecked()
    await expect(open).not.toHaveAttribute("href", /narrative=none/)

    await include.click()
    await expect(analysis).toContainText("The report opens with the computed figures alone.")
    await expect(analysis.getByRole("heading", { name: "Summary." })).toHaveCount(0)
    await expect(open).toHaveAttribute("href", /narrative=none/)
    await open.click()
    const doc = page.getByRole("article", { name: "Readiness report" })
    await expect(doc.getByRole("group", { name: "Figures" })).toBeVisible()
    await expect(doc.getByRole("region", { name: "The AI agent's analysis" })).toHaveCount(0)
  })

  test("a fresh analysis has no switch: nothing changed since it was written", async ({ page }) => {
    await page.goto("/discover/reports?realm=field")
    const analysis = card(page).getByRole("region", { name: "The AI agent's analysis" })
    await expect(analysis).toContainText("Written by the AI agent on 21 Sep 2026")
    await expect(analysis.getByRole("switch")).toHaveCount(0)
    await expect(card(page).getByRole("link", { name: "Open report" })).not.toHaveAttribute("href", /narrative=none/)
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
