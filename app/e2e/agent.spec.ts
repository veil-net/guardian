import type { Page } from "@playwright/test"

import { asRole, dialog, expect, isMobile, productPages, tableRows, test, toast } from "./fixtures"

/**
 * Protect's Agent page: what a person's own AI agent found in the realms they
 * see, its runs, and its setup. The fixtures' admin (r.okafor) has an agent
 * that hunts hourly and has checked in; the scoped manager (t.chen) has none.
 */

const PORT_SCAN = "Port scan of the office subnet from ws-ops-02"

/** The finding's sheet, by its title. */
const sheet = (page: Page, title = PORT_SCAN) => dialog(page, title)

/** A finding in the list, on either screen: the row's name button, or the phone's line. */
const openFinding = (page: Page, title: string) =>
  isMobile(page)
    ? page.getByRole("list", { name: "Findings" }).getByRole("button", { name: new RegExp(title) })
    : page.getByRole("button", { name: `Open ${title}` })

test.describe("the Agent page", () => {
  test("opens on the findings once the agent has checked in, with its figures and the open ones", async ({
    page,
    expectAccessible,
  }) => {
    await page.goto("/protect/agent")
    await expect(page.getByRole("heading", { level: 1, name: "Agent", exact: true })).toBeVisible()
    await expect(page.getByText(/^Checked in \d+m ago$/)).toBeVisible()
    await expect(page.getByRole("tab", { name: /^Findings/ })).toHaveAttribute("aria-selected", "true")

    const figures = page.getByRole("region", { name: "The agent's figures" })
    await expect(figures.getByRole("group", { name: "Findings · Open" })).toContainText("3")
    await expect(figures.getByRole("group", { name: "Findings · Open" })).toContainText("1critical")
    await expect(figures.getByRole("group", { name: "People · Time to acknowledge" })).toContainText("min")
    await expect(page.getByText(/^Coverage/)).toContainText("nodes observed")

    // Open and acknowledged, worst first in the API's order: newest change first.
    for (const title of [
      PORT_SCAN,
      "New SSH sessions from gateway-1 to office workstations",
      "Large upload to a host never seen before from rugged-01",
    ])
      await expect(openFinding(page, title)).toBeVisible()
    // Settled ones wait under Status.
    await expect(openFinding(page, "Nightly backup to bench-1 over TLS 1.2 without forward secrecy")).toHaveCount(0)
    await expectAccessible()
  })

  test("filters by severity, status and category in the API, kept in the address", async ({ page }) => {
    await page.goto("/protect/agent?tab=findings&severity=critical")
    await expect(openFinding(page, PORT_SCAN)).toBeVisible()
    await expect(openFinding(page, "Large upload to a host never seen before from rugged-01")).toHaveCount(0)

    await page.goto("/protect/agent?tab=findings&status=not-a-threat")
    await expect(openFinding(page, "Nightly backup to bench-1 over TLS 1.2 without forward secrecy")).toBeVisible()
    await expect(openFinding(page, PORT_SCAN)).toHaveCount(0)

    await page.goto("/protect/agent?tab=findings&category=exfiltration")
    await expect(openFinding(page, "Large upload to a host never seen before from rugged-01")).toBeVisible()
    await expect(openFinding(page, PORT_SCAN)).toHaveCount(0)
  })

  test("@desktop the toolbar's filters write the address", async ({ page }) => {
    await page.goto("/protect/agent?tab=findings")
    await page.getByRole("combobox", { name: "Severity" }).selectOption("medium")
    await expect(page).toHaveURL(/severity=medium/)
    await expect(tableRows(page)).toHaveCount(1)
    await expect(openFinding(page, "Large upload to a host never seen before from rugged-01")).toBeVisible()
  })

  test("a finding's sheet says what it comes to, what to do, the records, and lets a manager decide", async ({
    page,
    expectAccessible,
  }) => {
    await page.goto("/protect/agent?tab=findings")
    await openFinding(page, PORT_SCAN).click()
    const s = sheet(page)
    await expect(s).toBeVisible()
    await expect(page).toHaveURL(/finding=office%3A/)
    await expect(s.getByRole("region", { name: "Finding" })).toContainText("python3, run by svc-backup")
    await expect(s.getByRole("list", { name: "Suggested actions" }).getByRole("listitem")).toHaveCount(3)
    await expect(s.getByText("36 flow records")).toBeVisible()
    await expect(s.getByRole("list", { name: "Timeline" })).toContainText("Reported it, High, with 24 records.")
    await expectAccessible("[data-slot=sheet-content]")

    await s.getByRole("button", { name: "Acknowledge" }).click()
    await expect(s.getByText("Acknowledged", { exact: true })).toBeVisible()
    await expect(s.getByRole("button", { name: "Acknowledge" })).toHaveCount(0)
    await expect(s.getByRole("list", { name: "Timeline" })).toContainText("Marked it Acknowledged.")
  })

  test("a suggested block opens the console's own dialog; nothing runs by itself", async ({ page }) => {
    await page.goto("/protect/agent?tab=findings")
    await openFinding(page, PORT_SCAN).click()
    const s = sheet(page)
    await s.getByRole("button", { name: "Block", exact: true }).click()
    await expect(dialog(page, /^Block ws-ops-02/)).toBeVisible()
  })

  test("a step is marked done by the person who took it", async ({ page }) => {
    await page.goto("/protect/agent?tab=findings")
    await openFinding(page, PORT_SCAN).click()
    const step = sheet(page)
      .getByRole("list", { name: "Suggested actions" })
      .getByRole("listitem")
      .filter({ hasText: "Inspect the host" })
    await step.getByRole("button", { name: "Mark done" }).click()
    await expect(step).toContainText("Done by r.okafor")
  })

  test("a saved query runs again on the operator's ask", async ({ page }) => {
    await page.goto("/protect/agent?tab=findings")
    await openFinding(page, PORT_SCAN).click()
    await sheet(page).getByRole("button", { name: "Rerun query" }).click()
    await expect(sheet(page).getByText(/^\d+ records? now/)).toBeVisible()
  })

  test("a manager decides but may not block; blocking is an admin's", async ({ page }) => {
    await asRole(page, "manager")
    await page.goto(`/protect/agent?tab=findings`)
    await openFinding(page, PORT_SCAN).click()
    const s = sheet(page)
    await expect(s.getByRole("button", { name: "Block", exact: true })).toBeDisabled()
    await expect(s.getByRole("button", { name: "Acknowledge" })).toBeEnabled()
  })

  test("its runs, newest first, with the hours no check-in came", async ({ page }) => {
    await page.goto("/protect/agent?tab=runs")
    const runs = isMobile(page) ? page.getByRole("list", { name: "Runs" }) : page.locator("table")
    await expect(runs).toContainText("Scan from ws-ops-02 continues")
    await expect(runs).toContainText(/No check-in for 4 hours/)
  })

  test("setup: the account and its tasks, each client's setup, the linked clients and the schedule", async ({
    page,
    expectAccessible,
  }) => {
    await page.goto("/protect/agent?tab=setup")
    const setup = page.getByRole("list", { name: "Setup" })
    await expect(setup).toContainText("agent-r.okafor")
    await expect(page.getByRole("switch", { name: /^Intrusion hunting/ })).toBeChecked()

    await page.getByRole("tab", { name: "ChatGPT" }).click()
    await expect(setup.locator("pre").first()).toContainText("Authentication  OAuth")
    await expect(setup.locator("pre").first()).toContainText("guardian-sa-agt03e4f")
    await expect(page.getByRole("list", { name: "Linked clients" })).toContainText("ChatGPT")

    await page.getByRole("combobox", { name: "Intrusion hunting" }).selectOption("30")
    await expect(setup).toContainText("48 runs a day")
    await expect(setup.locator("pre").last()).toContainText("*/30 * * * *")
    await expectAccessible()
  })

  test("unlinking a client asks first, then stops it", async ({ page }) => {
    await page.goto("/protect/agent?tab=setup")
    await page.getByRole("list", { name: "Linked clients" }).getByRole("button", { name: "Unlink" }).click()
    const d = dialog(page, "Unlink ChatGPT?")
    await d.getByRole("button", { name: "Unlink" }).click()
    await expect(toast(page, "ChatGPT unlinked.")).toBeVisible()
    await expect(page.getByText(/^None yet/)).toBeVisible()
  })

  test("a person with no agent starts on Setup, and turns it on in steps, the secret shown once", async ({ page }) => {
    await asRole(page, "scoped-manager")
    await page.goto("/protect/agent")
    await expect(page.getByRole("tab", { name: "Setup" })).toHaveAttribute("aria-selected", "true")
    await page.getByRole("list", { name: "Setup" }).getByRole("button", { name: "Turn on the agent" }).click()
    const wizard = dialog(page, "Turn on the AI agent")
    // A manager hunts; Discover's plan and blocking are an admin's.
    await expect(wizard.getByRole("checkbox", { name: /^Quantum-safety/ })).toBeDisabled()
    await expect(wizard.getByRole("checkbox", { name: /^Let it block/ })).toBeDisabled()
    await wizard.getByRole("button", { name: "Next", exact: true }).click()
    await expect(wizard).toContainText("The realms you operate: lab")
    await wizard.getByRole("button", { name: "Next", exact: true }).click()
    await expect(wizard.getByLabel("The agent's account")).toContainText("agent-t.chen, new")
    await wizard.getByRole("button", { name: "Make the account" }).click()

    const secret = dialog(page, /agent-t\.chen created/)
    await expect(secret).toContainText("Shown once")
    await expect(secret).toContainText("Next: connect your AI client with these, on the Setup tab's step 2.")
    await secret.getByRole("button", { name: "Done" }).click()
    await expect(page.getByRole("switch", { name: /^Intrusion hunting/ })).toBeChecked()
  })

  test("a user has no agent, and Protect does not list it", async ({ page }) => {
    await asRole(page, "user")
    await page.goto("/protect/agent")
    await expect(page.getByText("Manager role required")).toBeVisible()
    await page.goto("/protect")
    await expect(productPages(page, "Protect").getByRole("link", { name: /^Nodes/ })).toBeVisible()
    await expect(productPages(page, "Protect").getByRole("link", { name: /^Agent/ })).toHaveCount(0)
  })

  test("@desktop Protect lists the page with its open critical and high findings", async ({ page }) => {
    await page.goto("/protect")
    await expect(
      productPages(page, "Protect").locator("li", { hasText: "Agent" }).getByText("2 critical or high findings open")
    ).toBeAttached()
  })
})

test.describe("Protect's overview", () => {
  /** One of the overview's two sections, by its heading. */
  const section = (page: Page, name: string) => page.getByRole("region", { name, exact: true })

  test("the agent's section comes first: its figures, the steps it suggests worst first, and its latest findings", async ({
    page,
  }) => {
    await page.goto("/protect")
    const agent = section(page, "Agent")
    const network = section(page, "Secure network")
    await expect(agent).toBeVisible()
    await expect(network.getByRole("heading", { name: "Network map" })).toBeVisible()
    expect((await agent.boundingBox())!.y, "the agent's section first").toBeLessThan((await network.boundingBox())!.y)

    const glance = agent.getByRole("region", { name: "The agent at a glance" })
    await expect(glance.getByRole("group", { name: "Findings · Open" })).toContainText("3")
    await expect(glance.getByRole("group", { name: "Agent · Last check-in" })).toContainText("On time")

    const steps = agent.getByRole("region", { name: "Suggested actions" })
    await expect(steps.getByRole("heading", { level: 3 })).toHaveText(["Critical3", "High1", "Medium1"])
    await expect(steps.getByRole("listitem")).toHaveCount(5)
    await expect(steps.getByRole("listitem").first()).toContainText("Block ws-ops-02")
    await expect(steps.getByRole("listitem").first()).toContainText("Scanning")
    // A suggested block is the console's own dialog, asked from here; nothing runs by itself.
    await steps.getByRole("listitem").first().getByRole("button", { name: /^Block/ }).first().click()
    await expect(dialog(page, /^Block ws-ops-02/)).toBeVisible()
    await page.keyboard.press("Escape")

    // The latest finding opens its sheet on the Agent page.
    await agent.getByRole("link", { name: new RegExp(`^Critical ${PORT_SCAN}`) }).click()
    await expect(page).toHaveURL(/\/protect\/agent\?.*finding=office%3A/)
    await expect(sheet(page)).toBeVisible()
  })

  test("a node with an open finding needs attention at the finding's severity, and is marked on the map's list", async ({
    page,
  }) => {
    await page.goto("/protect")
    const care = page.getByRole("region", { name: "Nodes needing attention" })
    const scan = care.getByRole("listitem").filter({ hasText: "ws-ops-02" })
    await expect(scan).toContainText("Open finding: Port scan of the office subnet from ws-ops-02")
    // Wide, its Open finding; on a phone, the row.
    await scan.getByRole("link").first().click()
    await expect(sheet(page)).toBeVisible()

    await page.goto("/protect")
    const map = page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: "Network map" }) })
    await map.getByRole("button", { name: "List view" }).click()
    const office = map.getByRole("list", { name: "Nodes in office" })
    await expect(office.getByRole("button", { name: /^Open ws-ops-02 · Critical finding/ })).toBeVisible()
    await expect(office.getByRole("button", { name: /^Open gateway-1 · High finding/ })).toBeVisible()
    await expect(office.getByRole("button", { name: /^Open ws-ops-01/ })).not.toContainText("finding")
  })

  test("a manager is offered the finding, not the block", async ({ page }) => {
    await asRole(page, "manager")
    await page.goto("/protect")
    const first = section(page, "Agent").getByRole("region", { name: "Suggested actions" }).getByRole("listitem").first()
    await expect(first).toContainText("Block ws-ops-02")
    await expect(first.getByRole("button", { name: /^Block/ })).toHaveCount(0)
    await expect(first.getByRole("link").first()).toHaveAttribute("href", /\/protect\/agent\?.*finding=office%3A/)
  })

  test("a person with no agent is shown the way to link one", async ({ page }) => {
    await asRole(page, "scoped-manager")
    await page.goto("/protect")
    const agent = section(page, "Agent")
    await expect(agent).toContainText("Link an AI agent")
    await agent.getByRole("link", { name: "Set up the agent" }).click()
    await expect(page).toHaveURL(/\/protect\/agent\?.*tab=setup/)
  })

  test("a user sees the secure network alone, and asks for no finding", async ({ page }) => {
    await asRole(page, "user")
    await page.goto("about:blank")
    const asked: string[] = []
    page.on("request", (r) => asked.push(new URL(r.url()).pathname))
    await page.goto("/protect")
    await expect(page.getByRole("heading", { level: 1, name: "Protect" })).toBeVisible()
    await expect(page.getByRole("heading", { name: "Network map" })).toBeVisible()
    await expect(section(page, "Agent")).toHaveCount(0)
    await expect(section(page, "Secure network")).toHaveCount(0)
    expect(asked.filter((p) => /\/(findings|agent)\b/.test(p))).toEqual([])
  })
})
