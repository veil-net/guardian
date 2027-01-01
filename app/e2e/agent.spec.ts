import type { Page } from "@playwright/test"

import {
  asRole,
  cliMode,
  dialog,
  expect,
  expectRefusal,
  isMobile,
  productPages,
  tableRows,
  test,
  toast,
} from "./fixtures"
import { setupPromptOf } from "@/lib/guardian/agent-clients"
import type { ApiAgentAccount } from "@/lib/guardian/api-types"

/** The fixtures' agent's hunt with `change` laid over it, as `GET /agent/tasks` answers it. Call it before the navigation. */
const huntIs = (page: Page, change: Record<string, unknown>) =>
  page.route("**/api/guardian/agent/tasks", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    const res = await route.fetch()
    const tasks = (await res.json()) as { task: string }[]
    await route.fulfill({ response: res, json: tasks.map((t) => (t.task === "hunt" ? { ...t, ...change } : t)) })
  })

/**
 * Protect's Agent page: what a person's own AI agent found in the realms they
 * see, its runs, and its setup. The fixtures' admin (r.okafor) has an agent
 * that hunts hourly and has checked in; the scoped manager (t.chen) has none.
 */

const PORT_SCAN = "Port scan of the office subnet from ws-ops-02"

/** A scoped manager's agent's service account, as the API answers one: it sees lab and hunts. */
const SCOPED_AGENT = {
  id: "5a6e7c1d-0000-4000-8000-00000000c0de",
  name: "agent-t.chen",
  description: "t.chen's AI agent, linked to guardian over MCP: its tasks set what it holds.",
  clientId: "guardian-sa-agtc0de",
  subject: "5a6e7c1d-0000-4000-8000-00000000c0df",
  scopes: ["flow-records:read", "findings:write"],
  realmScope: "specific",
  realmIds: ["lab"],
  enabled: true,
  expired: false,
  revoked: false,
  expiresAt: "2027-09-01T00:00:00Z",
  lastUsedAt: null,
  createdBy: "t.chen",
  createdAt: "2026-09-01T00:00:00Z",
  updatedAt: "2026-09-01T00:00:00Z",
  revokedBy: null,
  revokedAt: null,
}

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
    await page.goto("/defence/agent")
    await expect(page.getByRole("heading", { level: 1, name: "Intrusion Agent", exact: true })).toBeVisible()
    await expect(page.getByText(/^Checked in \d+m ago$/)).toBeVisible()
    await expect(page.getByRole("tab", { name: /^Findings/ })).toHaveAttribute("aria-selected", "true")

    const figures = page.getByRole("region", { name: "The agent's figures" })
    // The fixtures' open and acknowledged findings: seeds 1 (critical), 2 (high), 3 and 12 (medium), 13 and 14 (low).
    const open = figures.getByRole("group", { name: "Findings · Open" })
    await expect(open.getByText("6", { exact: true })).toBeVisible()
    for (const count of ["1critical", "1high", "2medium", "2low"]) await expect(open).toContainText(count)
    // Said as every duration on the console is: "42m", "3h 5m", "2d 4h", with its context after it.
    await expect(figures.getByRole("group", { name: "People · Time to acknowledge" })).toContainText(
      /\d+[dhm]median over 30 days/
    )
    await expect(page.getByText(/^Coverage/)).toContainText("nodes observed")

    // Open and acknowledged, each of them.
    for (const title of [
      PORT_SCAN,
      "New SSH sessions from gateway-1 to office workstations",
      "Large upload to a host never seen before from rugged-01",
      "ws-ops-02 copied 340 MB to an address it has never reached",
      "Failed logins to the domain controller from ws-ops-03 again",
      "rugged-05 tried to reach the field gateway after it was reported lost",
    ])
      await expect(openFinding(page, title)).toBeVisible()
    // Settled ones wait under Status.
    await expect(openFinding(page, "Nightly backup to bench-1 over TLS 1.2 without forward secrecy")).toHaveCount(0)
    await expectAccessible()
  })

  test("filters by severity, status and category in the API, kept in the address", async ({ page }) => {
    await page.goto("/defence/agent?tab=findings&severity=critical")
    await expect(openFinding(page, PORT_SCAN)).toBeVisible()
    await expect(openFinding(page, "Large upload to a host never seen before from rugged-01")).toHaveCount(0)

    await page.goto("/defence/agent?tab=findings&status=not-a-threat")
    await expect(openFinding(page, "Nightly backup to bench-1 over TLS 1.2 without forward secrecy")).toBeVisible()
    await expect(openFinding(page, PORT_SCAN)).toHaveCount(0)

    await page.goto("/defence/agent?tab=findings&category=exfiltration")
    await expect(openFinding(page, "Large upload to a host never seen before from rugged-01")).toBeVisible()
    await expect(openFinding(page, PORT_SCAN)).toHaveCount(0)
  })

  test("@desktop the toolbar's filters write the address", async ({ page }) => {
    await page.goto("/defence/agent?tab=findings")
    await page.getByRole("combobox", { name: "Severity" }).selectOption("medium")
    await expect(page).toHaveURL(/severity=medium/)
    // The fixtures' two open medium findings (seeds 3 and 12): the API's filter, not the first match.
    await expect(tableRows(page)).toHaveCount(2)
    await expect(openFinding(page, "Large upload to a host never seen before from rugged-01")).toBeVisible()
    await expect(openFinding(page, "ws-ops-02 copied 340 MB to an address it has never reached")).toBeVisible()
  })

  test("a finding's sheet says what it comes to, what to do, the records, and lets a manager decide", async ({
    page,
    expectAccessible,
  }) => {
    await page.goto("/defence/agent?tab=findings")
    await openFinding(page, PORT_SCAN).click()
    const s = sheet(page)
    await expect(s).toBeVisible()
    await expect(page).toHaveURL(/finding=office%3A/)
    await expect(s.getByRole("region", { name: "Finding" })).toContainText("python3, run by svc-backup")
    await expect(s.getByRole("list", { name: "Suggested actions" }).getByRole("listitem")).toHaveCount(3)
    await expect(s.getByText("36 flow records")).toBeVisible()
    await expect(s.getByRole("list", { name: "Timeline" })).toContainText(
      "Reported it, High, with 24 records and 1 saved query."
    )
    await expectAccessible("[data-slot=sheet-content]")

    await s.getByRole("button", { name: "Acknowledge" }).click()
    await expect(s.getByText("Acknowledged", { exact: true })).toBeVisible()
    await expect(s.getByRole("button", { name: "Acknowledge" })).toHaveCount(0)
    await expect(s.getByRole("list", { name: "Timeline" })).toContainText("Marked it Acknowledged.")
    // The list behind the sheet says it too.
    await page.keyboard.press("Escape")
    if (!isMobile(page)) await expect(tableRows(page).filter({ hasText: PORT_SCAN })).toContainText("Acknowledged")
  })

  test("a suggested block opens the console's own dialog; nothing runs by itself", async ({ page }) => {
    const sent: string[] = []
    page.on("request", (r) => {
      if (r.method() !== "GET" && r.url().includes("/api/guardian/"))
        sent.push(`${r.method()} ${new URL(r.url()).pathname}`)
    })
    await page.goto("/defence/agent?tab=findings")
    await openFinding(page, PORT_SCAN).click()
    const s = sheet(page)
    await s.getByRole("button", { name: "Block", exact: true }).click()
    await expect(dialog(page, /^Block ws-ops-02/)).toBeVisible()
    expect(sent).toEqual([])
  })

  test("a step is marked done by the person who took it", async ({ page }) => {
    await page.goto("/defence/agent?tab=findings")
    await openFinding(page, PORT_SCAN).click()
    const step = sheet(page)
      .getByRole("list", { name: "Suggested actions" })
      .getByRole("listitem")
      .filter({ hasText: "Inspect the host" })
    await step.getByRole("button", { name: "Mark done" }).click()
    await expect(step).toContainText("Done by r.okafor")
  })

  test("a saved query runs again on the operator's ask", async ({ page }) => {
    await page.goto("/defence/agent?tab=findings")
    await openFinding(page, PORT_SCAN).click()
    // Two of the port scan's saved queries: a search answers records, a summary groups.
    const query = (label: string) => sheet(page).getByRole("listitem").filter({ hasText: label })
    const search = query("python3 run by svc-backup, the last 4 hours")
    await search.getByRole("button", { name: "Rerun query" }).click()
    await expect(search.getByText(/^\d+ records? now/)).toBeVisible()
    const summary = query("The hosts python3 reached, the last 4 hours")
    await summary.getByRole("button", { name: "Rerun query" }).click()
    await expect(summary.getByText(/^\d+ groups? now/)).toBeVisible()
  })

  test("a saved probe or refusal query runs again, each row in its kind's words", async ({ page }) => {
    await page.goto("/defence/agent?tab=findings")
    await openFinding(page, PORT_SCAN).click()
    const query = (label: string) => sheet(page).getByRole("listitem").filter({ hasText: label })
    const scans = query("Who scanned out, the last 4 hours")
    await scans.getByRole("button", { name: "Rerun query" }).click()
    const groups = scans.getByRole("list", { name: "Groups now" })
    await expect(groups).toContainText("10.20.0.6 · python3")
    await expect(groups).toContainText(/\d[\d,]* probes/)
    const turnedAway = query("ws-ops-02 turned away at the gateways")
    await turnedAway.getByRole("button", { name: "Rerun query" }).click()
    const records = turnedAway.getByRole("list", { name: "Records now" })
    await expect(records).toContainText("introduction · blocked")
    await expect(records).toContainText("10.20.0.6")
    await expect(records).toContainText("3 refused")
    await expect(records).toContainText("peer n-ws-ops-02")
    // A search saved with `fields` shows what it holds, and makes up nothing it does not.
    const probedIn = query("What probed in, the last 4 hours")
    await probedIn.getByRole("button", { name: "Rerun query" }).click()
    const probeRows = probedIn.getByRole("list", { name: "Records now" })
    await expect(probeRows).toContainText("203.0.113.80")
    await expect(probeRows).toContainText("1024 probes")
    // An overflow summary is named as one.
    await expect(probeRows).toContainText("overflow")
    await expect(probeRows).not.toContainText(/\b0 (probes|addresses|ports)\b|—|\bout\b|\bin\b|undefined|null/)
    // A refusal summary groups in its own count, an overflow row's stage among them.
    const byStage = query("Refusals by stage, the last 4 hours")
    await byStage.getByRole("button", { name: "Rerun query" }).click()
    const stages = byStage.getByRole("list", { name: "Groups now" })
    await expect(stages).toContainText("gate")
    await expect(stages).toContainText("5100 refused")
  })

  test("a manager decides but may not block; blocking is an admin's", async ({ page }) => {
    await asRole(page, "manager")
    await page.goto(`/defence/agent?tab=findings`)
    await openFinding(page, PORT_SCAN).click()
    const s = sheet(page)
    await expect(s.getByRole("button", { name: "Block", exact: true })).toBeDisabled()
    await expect(s.getByRole("button", { name: "Acknowledge" })).toBeEnabled()
  })

  test("its runs, newest first, with the hours no check-in came", async ({ page }) => {
    await page.goto("/defence/agent?tab=runs")
    const runs = isMobile(page) ? page.getByRole("list", { name: "Runs" }) : page.locator("table")
    await expect(runs).toContainText("Scan from ws-ops-02 continues")
    await expect(runs).toContainText(/No check-in for 4 hours/)
  })

  test("setup: the account and its tasks, each client's setup, the linked clients and the schedule", async ({
    page,
    expectAccessible,
  }) => {
    await page.goto("/defence/agent?tab=setup")
    const setup = page.getByRole("list", { name: "Setup" })
    await expect(setup).toContainText("agent-r.okafor")
    await expect(page.getByRole("switch", { name: /^Intrusion hunting/ })).toBeChecked()

    await page.getByRole("tab", { name: "ChatGPT" }).click()
    await expect(setup.locator("pre").first()).toContainText("Authentication  OAuth")
    await expect(setup.locator("pre").first()).toContainText("guardian-sa-agt03e4f")
    await expect(page.getByRole("list", { name: "Linked clients" })).toContainText("ChatGPT")

    await page.getByRole("combobox", { name: "Intrusion hunting" }).selectOption("30")
    await expect(setup).toContainText("48 runs a day")
    await page.getByRole("tab", { name: "cron" }).click()
    await expect(setup.locator("pre").last()).toContainText("*/30 * * * *")
    await expectAccessible()
  })

  test("setup reads in the order a person does it: how often, then the AI schedules it at that", async ({
    page,
    isMobile,
  }) => {
    await page.goto("/defence/agent?tab=setup")
    const setup = page.getByRole("list", { name: "Setup" })
    await expect(setup.getByRole("heading", { level: 2 })).toHaveText([
      "1. Turn on what the agent does",
      "2. Connect your AI",
      "3. Choose how often",
      "4. Have your AI schedule it",
    ])
    const step = (n: string) => setup.getByRole("listitem").filter({ has: page.getByRole("heading", { name: n }) })
    await expect(step("3. Choose how often").getByRole("list", { name: "How often" })).toBeVisible()
    const schedule = step("4. Have your AI schedule it")
    // The first way offered is the person's own AI: the setup prompt, at the cadence step 3 holds.
    await expect(schedule.getByRole("tab", { name: "Your AI's scheduled tasks" })).toHaveAttribute(
      "aria-selected",
      "true"
    )
    // A cloud task is made from the setup prompt, so the routine form is not offered beside it.
    await expect(schedule.getByRole("tablist", { name: "Where it runs" }).getByRole("tab")).toHaveText([
      "Your AI's scheduled tasks",
      "cron",
      "systemd timer",
    ])
    await expect(schedule.getByRole("button", { name: "Copy the intrusion hunting setup prompt" })).toBeVisible()
    await expect(schedule).toContainText("Set up a scheduled task for me that runs on its own, with nobody watching.")
    // Claude Code's cloud tasks take claude.ai's connectors, never a server added in its CLI.
    // A phone taps the mark. A click's mouse hovers it first, which opens the tip, whose arrow can
    // then sit over the mark's centre and take the click (about 1 run in 40 on a phone's layout).
    const about = schedule.getByRole("button", { name: "About scheduled tasks" })
    await (isMobile ? about.tap() : about.click())
    await expect(page.locator("[data-slot=tooltip-content]")).toContainText("not one added with claude mcp add")
    await expect(schedule).toContainText("How often: every hour")
    await page.getByRole("combobox", { name: "Intrusion hunting" }).selectOption({ label: "Every day" })
    await expect(schedule).toContainText("How often: every day")
  })

  test("a scheduler of the person's own gets what each run does, and the file it reads it from", async ({ page }) => {
    await page.goto("/defence/agent?tab=setup")
    const setup = page.getByRole("list", { name: "Setup" })
    for (const way of ["cron", "systemd timer"]) {
      await page.getByRole("tab", { name: way }).click()
      await expect(setup.getByText("Intrusion hunting, saved as ~/guardian-hunt-prompt.txt", { exact: true })).toBeVisible()
      await expect(page.getByRole("button", { name: "Copy the intrusion hunting prompt" })).toBeVisible()
      await expect(setup.locator("pre").last()).toContainText("~/guardian-hunt-prompt.txt")
    }
  })

  test("the header copies the hunt's setup prompt, and opens Setup where the AIs can't schedule it", async ({ page }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"])
    await page.goto("/defence/agent?tab=findings")
    await page.getByRole("button", { name: "Copy the setup prompt", exact: true }).click()
    await expect(toast(page, "Setup prompt copied.")).toBeVisible()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(setupPromptOf("hunt", 60))

    await huntIs(page, { cadenceMinutes: 15 })
    await page.goto("/defence/agent?tab=findings")
    await page.getByRole("button", { name: "Open Setup", exact: true }).click()
    await expect(page.getByRole("tab", { name: /Setup/ })).toHaveAttribute("aria-selected", "true")
    await expect(page.getByRole("button", { name: "Copy the setup prompt", exact: true })).toHaveCount(0)
    // On Setup it would lead nowhere: step 4 says why.
    await expect(page.getByRole("button", { name: "Open Setup", exact: true })).toHaveCount(0)
  })

  test("a clipboard that refuses the setup prompt says where on Setup to copy it", async ({ page }) => {
    await page.addInitScript(() => {
      navigator.clipboard.writeText = () => Promise.reject(new DOMException("Denied", "NotAllowedError"))
    })
    await page.goto("/defence/agent?tab=findings")
    await page.getByRole("button", { name: "Copy the setup prompt", exact: true }).click()
    await expect(toast(page, "Clipboard access was denied. Copy the setup prompt from Setup's step 4.")).toBeVisible()
  })

  test("with no runs yet, the Runs tab points at where the AI is given its schedule", async ({ page }) => {
    await page.route("**/api/guardian/agent/runs?*", (route) =>
      route.request().method() === "GET" ? route.fulfill({ json: { items: [], next: null } }) : route.fallback()
    )
    await page.goto("/defence/agent?tab=runs")
    await expect(page.getByText("Setup's step 4 has your AI schedule it.", { exact: false })).toBeVisible()
  })

  test("unlinking a client asks first, then stops it", async ({ page }) => {
    await page.goto("/defence/agent?tab=setup")
    await page.getByRole("list", { name: "Linked clients" }).getByRole("button", { name: "Unlink" }).click()
    const d = dialog(page, "Unlink ChatGPT?")
    await d.getByRole("button", { name: "Unlink" }).click()
    await expect(toast(page, "ChatGPT unlinked.")).toBeVisible()
    await expect(page.getByText(/^None yet/)).toBeVisible()
  })

  test("a person with no agent starts on Setup, and turns it on in steps, the secret shown once", async ({ page }) => {
    await asRole(page, "scoped-manager")
    await page.goto("/defence/agent")
    await expect(page.getByRole("tab", { name: /Setup/ })).toHaveAttribute("aria-selected", "true")
    await page.getByRole("list", { name: "Setup" }).getByRole("button", { name: "Turn on the agent" }).click()
    const wizard = dialog(page, "Turn on Intrusion Agent")
    // Strictly scoped to Defence's hunt task: Discover's plan is absent; blocking is an admin's.
    await expect(wizard.getByRole("checkbox", { name: /^Quantum-safety/ })).toHaveCount(0)
    await expect(wizard.getByRole("checkbox", { name: /^Let it block/ })).toBeDisabled()
    await wizard.getByRole("button", { name: "Next", exact: true }).click()
    await expect(wizard).toContainText("The realms you operate: lab")
    await wizard.getByRole("button", { name: "Next", exact: true }).click()
    await expect(wizard.getByLabel("The agent's account")).toContainText(
      "agent-t.chen, new (four hex digits are added if the name is taken)"
    )
    await wizard.getByRole("button", { name: "Make the account" }).click()

    const secret = dialog(page, /agent-t\.chen created/)
    await expect(secret).toContainText("Shown once")
    await expect(secret).toContainText("Next: connect your AI client with these, on the Setup tab's step 2.")
    await secret.getByRole("button", { name: "Done" }).click()
    await expect(page.getByRole("switch", { name: /^Intrusion hunting/ })).toBeChecked()
    // What a manager may not turn on is not offered: Discover's plan and blocking are an admin's.
    await expect(page.getByRole("switch", { name: /^Quantum-safety/ })).toHaveCount(0)
    await expect(page.getByRole("switch", { name: /^Let it block/ })).toHaveCount(0)
  })

  test("a user turns on an agent that hunts on their own nodes, and nothing more", async ({ page }) => {
    await asRole(page, "user")
    await page.goto("/defence/agent")
    await expect(page.getByRole("tab", { name: /Setup/ })).toHaveAttribute("aria-selected", "true")
    await page.getByRole("list", { name: "Setup" }).getByRole("button", { name: "Turn on the agent" }).click()
    const wizard = dialog(page, "Turn on Intrusion Agent")
    // Strictly scoped to Defence's hunt task: Discover's plan is absent; blocking is an admin's.
    await expect(wizard.getByRole("checkbox", { name: /^Quantum-safety/ })).toHaveCount(0)
    await expect(wizard.getByRole("checkbox", { name: /^Let it block/ })).toBeDisabled()
    await wizard.getByRole("button", { name: "Next", exact: true }).click()
    // Its own nodes, which is no choice: no realm is offered.
    await expect(wizard).toContainText("Your own nodes, and no others.")
    await expect(wizard.getByRole("radio")).toHaveCount(0)
    await wizard.getByRole("button", { name: "Next", exact: true }).click()
    const review = wizard.getByLabel("The agent's account")
    await expect(review).toContainText("Your own nodes")
    // It reads no more than its owner: no inventory.
    await expect(review).not.toContainText(/inventory/i)
    await wizard.getByRole("button", { name: "Make the account" }).click()

    const secret = dialog(page, /agent-r\.okafor(-[0-9a-f]{4})? created/)
    await expect(secret).toContainText("Shown once")
    await secret.getByRole("button", { name: "Done" }).click()
    await expect(page.getByRole("switch", { name: /^Intrusion hunting/ })).toBeChecked()
    await expect(page.getByRole("switch", { name: /^Quantum-safety/ })).toHaveCount(0)
    await expect(page.getByRole("switch", { name: /^Let it block/ })).toHaveCount(0)
    await expect(page.getByText("your own nodes", { exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: "Edit the agent's realms" })).toHaveCount(0)
  })

  test("a user's agent account is theirs to manage, and its boundary is their own nodes", async ({ page }) => {
    await asRole(page, "user")
    await page.goto("/defence/agent?tab=setup")
    await page.getByRole("list", { name: "Setup" }).getByRole("button", { name: "Turn on the agent" }).click()
    const wizard = dialog(page, "Turn on Intrusion Agent")
    await wizard.getByRole("button", { name: "Next", exact: true }).click()
    await wizard.getByRole("button", { name: "Next", exact: true }).click()
    await wizard.getByRole("button", { name: "Make the account" }).click()
    await dialog(page, /created/).getByRole("button", { name: "Done" }).click()
    await page.getByRole("button", { name: "Manage account" }).click()
    const sheet = page.getByRole("dialog", { name: /agent-r\.okafor/ })
    await expect(sheet.getByRole("region", { name: "Realm boundary" })).toContainText("Your own nodes")
    await expect(sheet.getByRole("radio")).toHaveCount(0)
  })

  test("a user reads only the findings about their own nodes, and decides none", async ({ page, baseURL }) => {
    await page.goto("/defence/agent")
    const every = (await (await page.request.get("/api/guardian/findings?limit=200")).json()) as {
      items: { id: string; realmId: string; nodeIds: string[] }[]
    }
    // Leave the admin's page, so nothing it polls is asked as the user.
    await page.goto("about:blank")
    await asRole(page, "user")
    const realms = (await (await page.request.get("/api/guardian/realms")).json()) as { id: string }[]
    const owned = new Set<string>()
    for (const r of realms) {
      const nodes = (await (await page.request.get(`/api/guardian/realms/${r.id}/nodes`)).json()) as { id: string }[]
      for (const n of nodes) owned.add(n.id)
    }
    const res = await page.request.get("/api/guardian/findings?limit=200")
    expect(res.status()).toBe(200)
    const theirs = ((await res.json()) as { items: { nodeIds: string[] }[] }).items
    expect(theirs.every((f) => f.nodeIds.length > 0 && f.nodeIds.every((id) => owned.has(id)))).toBe(true)
    expect(theirs.length).toBeLessThan(every.items.length)
    // Their agent reports; a person who decides is their realm's operator.
    const f = every.items[0]
    const decided = await page.request.post(`/api/guardian/realms/${f.realmId}/findings/${f.id}/status`, {
      headers: { origin: new URL(baseURL!).origin },
      data: { status: "acknowledged" },
    })
    expect(decided.status()).toBe(403)
  })

  test("@desktop Defence lists the Intrusion Agent page with its open critical and high findings", async ({ page }) => {
    await page.goto("/defence")
    await expect(
      productPages(page, "Defence").locator("li", { hasText: "Intrusion Agent" }).getByText("2 critical or high findings open")
    ).toBeAttached()
  })
})

test.describe("the Agent page's findings, decided", () => {
  test("the filters go to the API as it takes them", async ({ page }) => {
    const asked = page.waitForRequest((r) => {
      const u = new URL(r.url())
      return u.pathname === "/api/guardian/findings" && u.searchParams.get("severity") === "critical"
    })
    await page.goto("/defence/agent?tab=findings&severity=critical")
    const q = new URL((await asked).url()).searchParams
    expect(q.get("status")).toBe("open,acknowledged")
    expect(q.has("category")).toBe(false)
  })

  test("a category's bar shows its open findings, whatever the status and severity were", async ({ page }) => {
    await page.goto("/defence/agent?tab=findings&status=all&severity=critical")
    await page
      .locator("[data-slot=card]")
      .filter({ hasText: "Open findings by category" })
      .getByRole("button", { name: "Exfiltration", exact: true })
      .click()
    await expect(page).toHaveURL(/category=exfiltration/)
    await expect(page).not.toHaveURL(/severity=|status=/)
    await expect(openFinding(page, "Large upload to a host never seen before from rugged-01")).toBeVisible()
  })

  test("a link that names no finding says so", async ({ page }) => {
    await page.goto("/defence/agent?tab=findings&finding=abc")
    await expect(page.getByText("This link does not name a finding.")).toBeVisible()
  })

  test("not a threat settles it, and it can be opened again", async ({ page }) => {
    await page.goto("/defence/agent?tab=findings")
    await openFinding(page, PORT_SCAN).click()
    const s = sheet(page)
    await s.getByRole("button", { name: "Not a threat" }).click()
    await expect(toast(page, `${PORT_SCAN}: not a threat.`)).toBeVisible()
    await expect(s.getByRole("button", { name: "Open again" })).toBeVisible()
    await expect(s.getByRole("button", { name: "Resolve" })).toHaveCount(0)

    await s.getByRole("button", { name: "Open again" }).click()
    await expect(s.getByRole("button", { name: "Acknowledge" })).toBeVisible()
  })

  test("a decision the API refuses says why beside the buttons, and changes nothing", async ({ page }) => {
    expectRefusal(page, 403)
    await page.route("**/api/guardian/realms/*/findings/*/status", (r) =>
      r.fulfill({ status: 403, json: { message: "Deciding this finding is for an operator of its realm." } })
    )
    await page.goto("/defence/agent?tab=findings")
    await openFinding(page, PORT_SCAN).click()
    const s = sheet(page)
    await s.getByRole("button", { name: "Resolve" }).click()
    await expect(s.getByRole("alert")).toHaveText("Deciding this finding is for an operator of its realm.")
    await expect(s.getByRole("button", { name: "Acknowledge" })).toBeVisible()
  })

  test("with console control off, a suggested block says it is set from conflux", async ({ page }) => {
    await cliMode(page)
    await page.goto("/defence/agent?tab=findings")
    await openFinding(page, PORT_SCAN).click()
    const block = sheet(page).getByRole("button", { name: "Block", exact: true })
    await expect(block).toBeDisabled()
    if (isMobile(page)) return
    await block.hover()
    await expect(page.getByText("Console control is off: blocks are set from conflux.")).toBeVisible()
  })

  test("a finding that follows a resolved one links to it", async ({ page }) => {
    await page.route("**/api/guardian/realms/*/findings/*", async (route) => {
      if (route.request().method() !== "GET") return route.continue()
      const res = await route.fetch()
      const f = (await res.json()) as { title: string; previousId: string | null }
      await route.fulfill({ response: res, json: f.title === PORT_SCAN ? { ...f, previousId: "earlier" } : f })
    })
    await page.goto("/defence/agent?tab=findings")
    await openFinding(page, PORT_SCAN).click()
    await expect(sheet(page).getByRole("link", { name: "Follows a resolved finding" })).toHaveAttribute(
      "href",
      /finding=office%3Aearlier/
    )
  })

  test("a summary that cannot be read says so where its figures would be", async ({ page }) => {
    // 503: answered at once, where a 500 is asked twice more.
    expectRefusal(page, 503)
    await page.route("**/api/guardian/findings/summary*", (r) =>
      r.fulfill({ status: 503, json: { message: "The findings could not be counted." } })
    )
    await page.goto("/defence/agent?tab=findings")
    await expect(page.getByText("Findings per day could not be loaded")).toBeVisible()
    await expect(page.getByText("Categories could not be loaded")).toBeVisible()
  })

  test("a later read of the summary that fails says so in every panel it feeds, and no count it gave stays", async ({
    page,
  }) => {
    expectRefusal(page, 503)
    let reads = 0
    await page.route("**/api/guardian/findings/summary?*", (route) => {
      reads++
      return reads === 1
        ? route.fallback()
        : route.fulfill({ status: 503, json: { message: "The findings could not be counted." } })
    })
    await page.goto("/defence/agent?tab=findings")
    const figures = page.getByRole("region", { name: "The agent's figures" })
    const open = figures.getByRole("group", { name: "Findings · Open" })
    await expect(open.getByText("6", { exact: true })).toBeVisible()
    const counted = page.getByRole("tab", { name: /^Findings\s*6$/ })
    await expect(counted).toHaveCount(1)
    // The table's filters count by severity from the same read.
    const severityCounts = page.locator('select[aria-label="Severity"] option', { hasText: " · " })
    await expect(severityCounts).not.toHaveCount(0)
    const failedRead = page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/api/guardian/findings/summary" && r.status() === 503
    )
    await page.getByRole("button", { name: "Refresh findings" }).click()
    expect(await (await failedRead).finished()).toBeNull()
    await expect(open.getByText("Could not be read.")).toBeVisible()
    await expect(counted).toHaveCount(0)
    await expect(severityCounts).toHaveCount(0)
    await expect(page.getByText("Findings per day could not be loaded")).toBeVisible()
    await expect(page.getByText("Categories could not be loaded")).toBeVisible()
  })

  test("a later read of the tasks that fails says so on the last run's figure and Setup's schedule, and the check-in marks go", async ({
    page,
  }) => {
    expectRefusal(page, 503)
    let reads = 0
    await page.route("**/api/guardian/agent/tasks", (route) => {
      if (route.request().method() !== "GET") return route.fallback()
      reads++
      return reads === 1
        ? route.fallback()
        : route.fulfill({ status: 503, json: { message: "The API cannot be reached. Try again in a moment." } })
    })
    await page.goto("/defence/agent?tab=findings")
    // The findings' line of what the agent does, from the same read.
    const doing = page.getByText(/ · hunting /)
    await expect(doing).toBeVisible()
    await page.getByRole("tab", { name: /Setup/ }).click()
    await expect(page.getByRole("button", { name: "Copy the intrusion hunting setup prompt" })).toBeVisible()
    // The header's mark, and Setup's own for the task while Setup is open.
    const mark = page.getByText(/^Checked in \d+m ago$/)
    await expect(mark).toHaveCount(2)
    const often = page.getByRole("list", { name: "How often" })
    await expect(often.getByText(/^Checked in/)).toHaveCount(1)
    const failedRead = page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/api/guardian/agent/tasks" && r.status() === 503
    )
    await page
      .getByRole("list", { name: "How often" })
      .getByRole("combobox", { name: "Intrusion hunting" })
      .selectOption({ label: "Every day" })
    expect(await (await failedRead).finished()).toBeNull()
    await expect(often.getByText(/^Checked in/)).toHaveCount(0)
    await expect(often.getByText("Could not be read.")).toBeVisible()
    await page.getByRole("tab", { name: /^Findings/ }).click()
    const run = page
      .getByRole("region", { name: "The agent's figures" })
      .getByRole("group", { name: "Last run · Records examined" })
    await expect(run.getByText("Could not be read.")).toBeVisible()
    await expect(mark).toHaveCount(0)
    await expect(doing).toHaveCount(0)
  })

  test("the summary's days are the reader's: the browser's zone goes with it", async ({ page }) => {
    const asked = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/guardian/findings/summary")
    await page.goto("/defence/agent?tab=findings")
    const q = new URL((await asked).url()).searchParams
    expect(q.get("tz")).toBe(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone))
    expect(q.get("days")).toBe("30")
    expect(q.has("from")).toBe(false)
  })
})

test.describe("the Agent page's setup, changed", () => {
  /** The agent's account as the API answers it, its service account changed, and the answer's own fields (`agent`). */
  const accountIs = (page: Page, change: Record<string, unknown>, agent: Record<string, unknown> = {}) =>
    page.route("**/api/guardian/agent/account", async (route) => {
      if (route.request().method() !== "GET") return route.continue()
      const res = await route.fetch()
      const a = (await res.json()) as { account: Record<string, unknown> | null }
      await route.fulfill({
        response: res,
        json: { ...a, ...agent, account: a.account && { ...a.account, ...change } },
      })
    })

  test("rotating the secret asks first, then shows the new one once with the MCP endpoint", async ({ page }) => {
    await page.goto("/defence/agent?tab=setup")
    await page.getByRole("button", { name: "Rotate secret" }).click()
    const ask = dialog(page, "Rotate the agent's secret?")
    await expect(ask).toContainText("The old secret stops working, and so does every token made with it.")
    await ask.getByRole("button", { name: "Rotate secret" }).click()
    const secret = dialog(page, /^Secret rotated for agent-r\.okafor/)
    await expect(secret).toContainText("Shown once")
    await expect(secret).toContainText("MCP endpoint")
  })

  test("Discover's link offers to add the plan's task to an admin's agent", async ({ page }) => {
    await page.goto("/discover/agent?tab=setup&task=quantum-safety")
    await page.getByRole("button", { name: "Add quantum-safety plan and report" }).click()
    await expect(toast(page, "Quantum-safety plan and report turned on.")).toBeVisible()
    await expect(page.getByRole("switch", { name: /^Quantum-safety/ })).toBeChecked()
  })

  test("a task turned off stops, and its switch says so", async ({ page }) => {
    await page.goto("/defence/agent?tab=setup")
    const hunt = page.getByRole("switch", { name: /^Intrusion hunting/ })
    await hunt.click()
    await expect(hunt).not.toBeChecked()
    // Hunting was its only task: guardian pauses its account, and turning a task on enables it again.
    await expect(page.getByRole("status").filter({ hasText: "paused while every task is off" })).toBeVisible()
    await hunt.click()
    await expect(hunt).toBeChecked()
    await expect(page.getByRole("status").filter({ hasText: "paused while every task is off" })).toHaveCount(0)
  })

  test("the block switch turns on for an admin", async ({ page }) => {
    await page.goto("/defence/agent?tab=setup")
    const block = page.getByRole("switch", { name: /^Let it block/ })
    await expect(block).not.toBeChecked()
    await block.click()
    await expect(block).toBeChecked()
    await expect(page.getByRole("list", { name: "What it does" })).toContainText(
      "On: it may block a node when you ask it to."
    )
  })

  test("each client's setup names guardian's MCP address and the agent's client", async ({ page }) => {
    await page.goto("/defence/agent?tab=setup")
    const setup = page.getByRole("list", { name: "Setup" })
    for (const label of ["Claude Code", "claude.ai and Claude Desktop", "ChatGPT", "Other MCP client"]) {
      await page.getByRole("tab", { name: label, exact: true }).click()
      await expect(setup.locator("pre").first()).toContainText("/mcp")
      await expect(setup.getByRole("button", { name: `Copy the ${label} setup`, exact: true })).toBeVisible()
    }
    for (const label of ["claude.ai and Claude Desktop", "ChatGPT", "Other MCP client"]) {
      await page.getByRole("tab", { name: label, exact: true }).click()
      await expect(setup.locator("pre").first()).toContainText("guardian-sa-agt03e4f")
    }
  })

  test("the redirect addresses are edited in place, and one is always kept", async ({ page }) => {
    await page.goto("/defence/agent?tab=setup")
    await page.getByRole("button", { name: "Edit allowed redirect addresses" }).click()
    const field = page.getByRole("textbox", { name: "Allowed redirect addresses" })
    await field.fill("")
    await page.getByRole("button", { name: "Save", exact: true }).click()
    await expect(page.getByText("Keep at least one address.")).toBeVisible()

    await field.fill("https://client.example/callback\nhttp://localhost:33418/callback")
    await page.getByRole("button", { name: "Save", exact: true }).click()
    await expect(page.getByText("https://client.example/callback", { exact: true })).toBeVisible()
    await expect(page.getByText("http://localhost:33418/callback", { exact: true })).toBeVisible()
  })

  test("the agent's realms are changed in place, by turning its task on again with them", async ({ page }) => {
    await page.goto("/defence/agent?tab=setup")
    const setup = page.getByRole("list", { name: "Setup" })
    await expect(setup).toContainText("agent-r.okafor · all realms")
    await setup.getByRole("button", { name: "Edit the agent's realms" }).click()
    const form = setup.getByRole("form", { name: "Edit the agent's realms" })
    await form.getByRole("tab", { name: "Chosen realms" }).click()
    await form.getByRole("button", { name: "Save", exact: true }).click()
    await expect(form).toContainText("Choose at least one realm.")

    const input = form.getByLabel("Search sub-realms")
    await input.click()
    await input.fill("lab")
    await page.getByRole("option", { name: /lab/ }).click()
    const sent = page.waitForRequest(
      (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/guardian/agent/tasks/hunt/on"
    )
    await form.getByRole("button", { name: "Save", exact: true }).click()
    expect((await sent).postDataJSON()).toEqual({ realmScope: "specific", realmIds: [expect.any(String)] })
    await expect(setup).toContainText("agent-r.okafor · lab")
  })

  test("a privilege an admin took off the agent is named on Setup, with the task it stops", async ({ page }) => {
    // An admin changes a person's agent on Service accounts, where it says whose agent it is.
    await page.goto("/manage/service-accounts")
    await page.getByRole("button", { name: /agent-r\.okafor/ }).first().click()
    const sheet = page.getByRole("dialog", { name: "agent-r.okafor", exact: true })
    await expect(sheet.getByText("AI agent of", { exact: true })).toBeVisible()
    await expect(sheet.getByRole("button", { name: "How an agent's privileges change" })).toBeVisible()
    await sheet.getByRole("switch", { name: "Flow records read" }).click()
    const saved = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && new URL(r.url()).pathname.startsWith("/api/guardian/service-accounts/")
    )
    await sheet.getByRole("button", { name: "Save changes" }).click()
    expect((await saved).status()).toBe(200)

    // Its owner is told what it no longer does, and that turning a task on will not give it back.
    await page.goto("/defence/agent?tab=setup")
    const notice = page.getByRole("status").filter({ hasText: "Your agent no longer" })
    await expect(notice).toHaveText(
      "Your agent no longer reads flow records, so intrusion hunting can't run. Turning a task on won't give that back: change its privileges under Manage account."
    )
  })

  test("a privilege an admin took off that no task needs is named without a task", async ({ page }) => {
    await accountIs(page, {}, { withheld: ["audit-logs:read"] })
    await page.goto("/defence/agent?tab=setup")
    await expect(page.getByRole("status").filter({ hasText: "Your agent no longer" })).toHaveText(
      "Your agent no longer reads audit logs. Turning a task on won't give that back."
    )
  })

  test("its owner manages the agent's account from Setup in a side panel, offered only what they hold", async ({
    page,
  }) => {
    await page.goto("/defence/agent?tab=setup")
    await page.getByRole("button", { name: "Manage account" }).click()
    const panel = page.getByRole("dialog", { name: "agent-r.okafor", exact: true })
    await expect(panel.getByRole("button", { name: "Disable" })).toBeVisible()
    await expect(panel.getByRole("button", { name: "Revoke" })).toBeVisible()
    await panel.getByRole("switch", { name: "Flow records read" }).click()
    const saved = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && new URL(r.url()).pathname === "/api/guardian/agent/account"
    )
    await panel.getByRole("button", { name: "Save changes" }).click()
    expect((await saved).status()).toBe(200)
    await page.keyboard.press("Escape")
    await expect(page.getByRole("status").filter({ hasText: "Your agent no longer" })).toContainText(
      "Your agent no longer reads flow records, so intrusion hunting can't run."
    )
  })

  test("a manager's agent offers only what a manager holds", async ({ page }) => {
    await accountIs(page, {}, { mayHold: ["realms:read", "nodes:read", "telemetry:read", "flow-records:read", "findings:read", "findings:write"] })
    await page.goto("/defence/agent?tab=setup")
    await page.getByRole("button", { name: "Manage account" }).click()
    const panel = page.getByRole("dialog", { name: "agent-r.okafor", exact: true })
    await expect(panel.getByRole("switch", { name: "Flow records read" })).toBeVisible()
    await expect(panel.getByRole("switch", { name: "Agent findings write" })).toBeVisible()
    await expect(panel.getByRole("switch", { name: "Node control write" })).toHaveCount(0)
    await expect(panel.getByRole("switch", { name: "Audit logs read" })).toHaveCount(0)
  })

  test("its owner disables the agent with every task on or off, and enables it again", async ({ page }) => {
    await page.goto("/defence/agent?tab=setup")
    await page.getByRole("switch", { name: /^Intrusion hunting/ }).click()
    await page.getByRole("button", { name: "Manage account" }).click()
    const panel = page.getByRole("dialog", { name: "agent-r.okafor", exact: true })
    await panel.getByRole("button", { name: "Enable" }).click()
    await dialog(page, "Enable agent-r.okafor?").getByRole("button", { name: "Enable" }).click()
    await expect(toast(page, "agent-r.okafor enabled.")).toBeVisible()
    await expect(panel.getByRole("button", { name: "Disable" })).toBeVisible()
  })

  test("an agent revoked on Service accounts is gone from its owner's Setup, without a reload (U14)", async ({ page }) => {
    await page.goto("/defence/agent?tab=setup")
    await expect(page.getByRole("list", { name: "Setup" })).toContainText("agent-r.okafor")
    // In the page, as a person moves about the console: what the Agent page read stays cached.
    await page.getByRole("button", { name: "Search or jump to" }).click()
    await dialog(page, "Search or jump to").getByRole("combobox", { name: "Search or jump to" }).fill("Service accounts")
    await dialog(page, "Search or jump to").getByRole("option", { name: /^Service accounts/ }).first().click()
    await expect(page.getByRole("heading", { name: "Service accounts", level: 1 })).toBeVisible()
    await page.getByRole("button", { name: /agent-r\.okafor/ }).first().click()
    const sheet = page.getByRole("dialog", { name: "agent-r.okafor", exact: true })
    await sheet.getByRole("button", { name: "Revoke" }).click()
    await dialog(page, /Revoke agent-r\.okafor/).getByRole("button", { name: "Revoke service account" }).click()
    await expect(toast(page, /Revoked/)).toBeVisible()
    await page.keyboard.press("Escape")
    await page.goBack()
    await expect(page).toHaveURL(/\/defence\/agent/)
    await expect(page.getByRole("button", { name: "Turn on the agent" }).first()).toBeVisible()
  })

  test("an agent's secret rotated on Service accounts has its owner's agent read again on the way back (U14)", async ({ page }) => {
    await page.goto("/defence/agent?tab=setup")
    await expect(page.getByRole("list", { name: "Setup" })).toContainText("agent-r.okafor")
    await page.getByRole("button", { name: "Search or jump to" }).click()
    await dialog(page, "Search or jump to").getByRole("combobox", { name: "Search or jump to" }).fill("Service accounts")
    await dialog(page, "Search or jump to").getByRole("option", { name: /^Service accounts/ }).first().click()
    await expect(page.getByRole("heading", { name: "Service accounts", level: 1 })).toBeVisible()
    await page.getByRole("button", { name: /agent-r\.okafor/ }).first().click()
    const sheet = page.getByRole("dialog", { name: "agent-r.okafor", exact: true })
    await sheet.getByRole("button", { name: "Rotate secret" }).click()
    await dialog(page, "Rotate client secret?").getByRole("button", { name: "Rotate secret" }).click()
    await dialog(page, /Secret rotated for agent-r\.okafor/).getByRole("button", { name: "Done" }).click()
    await page.keyboard.press("Escape")
    // Back on the Agent page within the queries' stale time: what it read is read again, not shown from the cache.
    const reread = page.waitForRequest((r) => r.method() === "GET" && new URL(r.url()).pathname === "/api/guardian/agent/account", {
      timeout: 5_000,
    })
    await page.goBack()
    await expect(page).toHaveURL(/\/defence\/agent/)
    await reread
  })

  test("its owner revokes the agent's account, asked first; its tasks go off with it", async ({ page }) => {
    await page.goto("/defence/agent?tab=setup")
    await page.getByRole("button", { name: "Manage account" }).click()
    await page.getByRole("dialog", { name: "agent-r.okafor", exact: true }).getByRole("button", { name: "Revoke" }).click()
    const ask = dialog(page, "Revoke agent-r.okafor?")
    const gone = page.waitForResponse(
      (r) => r.request().method() === "DELETE" && new URL(r.url()).pathname === "/api/guardian/agent/account"
    )
    await ask.getByRole("button", { name: "Revoke service account" }).click()
    expect((await gone).status()).toBe(200)
    await expect(toast(page, "Revoked service account agent-r.okafor.")).toBeVisible()
    await expect(page.getByRole("button", { name: "Turn on the agent" })).toBeVisible()
  })

  test("an expired account says so, and is renewed from Setup by turning its task on again", async ({ page }) => {
    await accountIs(page, { expired: true, expiresAt: "2026-01-01T00:00:00Z" })
    await page.goto("/defence/agent?tab=setup")
    const notice = page.getByRole("status").filter({ hasText: "has expired" })
    // Said before the press: an expired account comes back only with a new secret.
    await expect(notice).toContainText("Renew it for another year, with a new secret for your AI clients.")
    const renew = page.waitForRequest(
      (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/guardian/agent/tasks/hunt/on"
    )
    await notice.getByRole("button", { name: "Renew" }).click()
    // Only the task it already does: nothing else about the agent changes.
    expect((await renew).postDataJSON()).toEqual({})
    await expect(toast(page, "Your agent's account is renewed for a year.")).toBeVisible()
  })

  test("a secret a turn-on answers is shown once, as a rotation's is", async ({ page }) => {
    await accountIs(page, { expired: true, expiresAt: "2026-01-01T00:00:00Z" })
    await page.route("**/api/guardian/agent/tasks/hunt/on", async (route) => {
      const res = await route.fetch()
      const a = (await res.json()) as { account: Record<string, unknown> | null }
      await route.fulfill({ response: res, json: { ...a, clientSecret: "gsec_renewed_secret" } })
    })
    await page.goto("/defence/agent?tab=setup")
    await page.getByRole("status").filter({ hasText: "has expired" }).getByRole("button", { name: "Renew" }).click()
    const secret = dialog(page, /^Secret rotated for agent-r\.okafor/)
    await expect(secret).toContainText("Shown once")
    await expect(secret).toContainText("gsec_renewed_secret")
  })

  test("an end an admin set is theirs: no renewal is offered, and the notice says who moves it", async ({ page }) => {
    await accountIs(page, { expiresAt: "2026-10-03T00:00:00Z" }, { expiryByAdmin: true })
    await page.goto("/defence/agent?tab=setup")
    const notice = page.getByRole("status").filter({ hasText: "expires on 3 Oct 2026" })
    await expect(notice).toContainText("An admin set its end: extend it under Manage account.")
    await expect(notice.getByRole("button", { name: "Renew" })).toHaveCount(0)
    await expect(notice).not.toContainText("Renew it for another year.")
  })

  test("a renewal refused because an admin has since set its end says who moves it, not why the API would", async ({
    page,
  }) => {
    // Between the read and the press an admin set its end: the API answers it unrenewed, and the end theirs, from
    // then on.
    let byAdmin = false
    await page.route("**/api/guardian/agent/account", async (route) => {
      if (route.request().method() !== "GET") return route.continue()
      const res = await route.fetch()
      const a = (await res.json()) as { account: Record<string, unknown> | null }
      await route.fulfill({
        response: res,
        json: {
          ...a,
          expiryByAdmin: byAdmin,
          account: a.account && { ...a.account, expiresAt: "2026-10-03T00:00:00Z" },
        },
      })
    })
    await page.route("**/api/guardian/agent/tasks/hunt/on", async (route) => {
      byAdmin = true
      const res = await route.fetch()
      const a = (await res.json()) as { account: Record<string, unknown> | null }
      await route.fulfill({
        response: res,
        json: {
          ...a,
          account: a.account && { ...a.account, expiresAt: "2026-10-03T00:00:00Z" },
          expiryByAdmin: true,
        },
      })
    })
    await page.goto("/defence/agent?tab=setup")
    const notice = page.getByRole("status").filter({ hasText: "expires on 3 Oct 2026" })
    await notice.getByRole("button", { name: "Renew" }).click()
    await expect(notice).toContainText("An admin set its end: extend it under Manage account.")
    await expect(notice).not.toContainText("Its account was not renewed")
    await expect(notice.getByRole("button", { name: "Renew" })).toHaveCount(0)
  })

  test("an account within a month of its end offers to renew it", async ({ page }) => {
    // Ten days after the fixtures' fixed now (23 Sep 2026).
    await accountIs(page, { expiresAt: "2026-10-03T00:00:00Z" })
    await page.goto("/defence/agent?tab=setup")
    const notice = page.getByRole("status").filter({ hasText: "expires on 3 Oct 2026" })
    await expect(notice).toContainText("Renew it for another year.")
    await expect(notice.getByRole("button", { name: "Renew" })).toBeVisible()
  })

  test("a disabled account says where its owner enables it again", async ({ page }) => {
    await accountIs(page, { enabled: false })
    await page.goto("/defence/agent?tab=setup")
    await expect(page.getByRole("status").filter({ hasText: "is disabled" })).toHaveText(
      "Its account is disabled: no AI client can reach guardian as it. Enable it again under Manage account."
    )
  })

  test("an account an admin disabled is not called paused when its tasks are off too", async ({ page }) => {
    // The API's `pausedByTasks` tells the two apart: false where an admin disabled it, whatever its tasks. That a
    // task turned on leaves it disabled is the fixture's, held in fixture-agent.spec.ts.
    await accountIs(page, { enabled: false }, { tasks: { hunt: false, "quantum-safety": false }, pausedByTasks: false })
    await page.goto("/defence/agent?tab=setup")
    await expect(page.getByRole("status").filter({ hasText: "is disabled" })).toContainText("Enable it again under Manage account.")
    await expect(page.getByText("paused while every task is off")).toHaveCount(0)
  })

  test("an account paused by its tasks says a task turned on enables it again", async ({ page }) => {
    await accountIs(page, { enabled: false }, { tasks: { hunt: false, "quantum-safety": false }, pausedByTasks: true })
    await page.goto("/defence/agent?tab=setup")
    await expect(page.getByRole("status").filter({ hasText: "paused while every task is off" })).toContainText(
      "turn one on to enable it again."
    )
  })

  test("an account more than a month from its end, if by hours, is not offered a renewal the API would not make", async ({
    page,
  }) => {
    // 30 days and 12 hours after the fixtures' fixed now (23 Sep 2026, 05:48): 30 whole days, but past the API's 30 days.
    await accountIs(page, { expiresAt: "2026-10-23T17:48:00Z" })
    await page.goto("/defence/agent?tab=setup")
    await expect(page.getByRole("switch", { name: /^Intrusion hunting/ })).toBeChecked()
    await expect(page.getByRole("status").filter({ hasText: "expires on" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Renew" })).toHaveCount(0)
  })

  test("a renewal the API did not make is not said to be made", async ({ page }) => {
    await accountIs(page, { expiresAt: "2026-10-03T00:00:00Z" })
    // The turn-on answers the same end: nothing was renewed.
    await page.route("**/api/guardian/agent/tasks/hunt/on", async (route) => {
      const res = await route.fetch()
      const a = (await res.json()) as { account: Record<string, unknown> | null }
      await route.fulfill({
        response: res,
        json: { ...a, account: a.account && { ...a.account, expiresAt: "2026-10-03T00:00:00Z" } },
      })
    })
    await page.goto("/defence/agent?tab=setup")
    const notice = page.getByRole("status").filter({ hasText: "expires on 3 Oct 2026" })
    await notice.getByRole("button", { name: "Renew" }).click()
    await expect(notice).toContainText("Its account was not renewed")
    await expect(toast(page, "Your agent's account is renewed for a year.")).toHaveCount(0)
  })

  test("the realms form sends only the realms it shows: one no longer there is let go", async ({ page }) => {
    // The agent still names a realm since archived ("gone"): the form neither shows it nor sends it.
    await accountIs(page, { realmScope: "specific", realmIds: ["lab", "gone"] })
    await page.goto("/defence/agent?tab=setup")
    const setup = page.getByRole("list", { name: "Setup" })
    await setup.getByRole("button", { name: "Edit the agent's realms" }).click()
    const form = setup.getByRole("form", { name: "Edit the agent's realms" })
    const sent = page.waitForRequest(
      (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/guardian/agent/tasks/hunt/on"
    )
    await form.getByRole("button", { name: "Save", exact: true }).click()
    expect((await sent).postDataJSON()).toEqual({ realmScope: "specific", realmIds: ["lab"] })
  })

  test("a manager who operates no realm is told so where its realms are chosen", async ({ page }) => {
    await asRole(page, "scoped-manager")
    // Their memberships, none an operator's; and an agent made while they were one.
    await page.route("**/api/guardian/auth/me", async (route) => {
      const res = await route.fetch()
      const me = (await res.json()) as { memberships?: Record<string, unknown>[] }
      await route.fulfill({
        response: res,
        json: { ...me, memberships: (me.memberships ?? []).map((m) => ({ ...m, access: "viewer" })) },
      })
    })
    await page.route("**/api/guardian/agent/account", (route) =>
      route.request().method() !== "GET"
        ? route.continue()
        : route.fulfill({
            json: {
              account: SCOPED_AGENT,
              tasks: { hunt: true, "quantum-safety": false },
              blockNodes: false,
              redirectUris: ["http://localhost:33418/callback"],
              pausedByTasks: false,
              expiryByAdmin: false,
              withheld: [],
            },
          })
    )
    await page.goto("/defence/agent?tab=setup")
    const setup = page.getByRole("list", { name: "Setup" })
    await setup.getByRole("button", { name: "Edit the agent's realms" }).click()
    const form = setup.getByRole("form", { name: "Edit the agent's realms" })
    await expect(form).toContainText("You operate no realm, so it would see none.")
    await expect(form).not.toContainText("Own created sub-realms")
  })

  test("a manager following the plan's link is offered no task it did not ask for", async ({ page }) => {
    // The plan's task is an admin's: a manager's Setup offers neither it nor hunting in its place.
    await asRole(page, "manager")
    await accountIs(page, {}, { tasks: { hunt: false, "quantum-safety": false } })
    await page.goto("/defence/agent?tab=setup&task=quantum-safety")
    await expect(page.getByRole("list", { name: "What it does" })).toBeVisible()
    await expect(page.getByText(/^Add .* to your agent$/)).toHaveCount(0)
  })

  test("the prompts wait for the tasks' cadence: nothing to copy until it is read", async ({ page }) => {
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route("**/api/guardian/agent/tasks", async (route) => {
      if (route.request().method() !== "GET") return route.fallback()
      await held
      await route.fallback()
    })
    await page.goto("/defence/agent?tab=setup")
    await expect(page.getByRole("status").filter({ hasText: "Loading the prompts…" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Copy the intrusion hunting setup prompt" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Copy the setup prompt", exact: true })).toHaveCount(0)
    release()
    await expect(page.getByRole("button", { name: "Copy the intrusion hunting setup prompt" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Copy the setup prompt", exact: true })).toBeVisible()
  })

  test("prompts the tasks could not be read for are not written from a guess", async ({ page }) => {
    expectRefusal(page, 503)
    await page.route("**/api/guardian/agent/tasks", (route) =>
      route.request().method() === "GET"
        ? route.fulfill({ status: 503, json: { message: "The API cannot be reached. Try again in a moment." } })
        : route.fallback()
    )
    await page.goto("/defence/agent?tab=setup")
    const failed = page.getByRole("alert").filter({ hasText: "The prompts could not be loaded" })
    await expect(failed).toBeVisible()
    await expect(failed.getByRole("button", { name: "Retry" })).toBeVisible()
    await expect(page.getByText(/start the last/)).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Copy the setup prompt", exact: true })).toHaveCount(0)
  })

  test("prompts already read stay when a later read of the tasks fails", async ({ page }) => {
    expectRefusal(page, 503)
    let reads = 0
    await page.route("**/api/guardian/agent/tasks", (route) => {
      if (route.request().method() !== "GET") return route.fallback()
      reads++
      return reads === 1
        ? route.fallback()
        : route.fulfill({ status: 503, json: { message: "The API cannot be reached. Try again in a moment." } })
    })
    await page.goto("/defence/agent?tab=setup")
    const copy = page.getByRole("button", { name: "Copy the intrusion hunting setup prompt" })
    await expect(copy).toBeVisible()
    // A cadence change reads the tasks again, which fails: what was read, with the change, stays.
    const failedRead = page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/api/guardian/agent/tasks" && r.status() === 503
    )
    await page
      .getByRole("list", { name: "How often" })
      .getByRole("combobox", { name: "Intrusion hunting" })
      .selectOption({ label: "Every day" })
    // The failed read has reached the page and been read; then a task (the query's notice of it is one) and two
    // frames, so the page has drawn what it made of it before anything below is looked at.
    expect(await (await failedRead).finished()).toBeNull()
    await page.evaluate(
      () => new Promise((done) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(done)), 0))
    )
    await expect(copy).toBeVisible()
    await expect(page.getByText("start the last day before now")).toBeVisible()
    const failed = page.getByRole("alert").filter({ hasText: /The (prompts|schedule) could not be loaded/ })
    await expect(failed).toHaveCount(0)
  })

  for (const [cadenceMinutes, span] of [
    [1440, "day"],
    // A cloud task runs hourly at most: a shorter cadence still falls back an hour.
    [15, "hour"],
  ] as const) {
    test(`a hunt every ${cadenceMinutes} minutes falls back the last ${span} when it cannot read its last check-in`, async ({
      page,
    }) => {
      await huntIs(page, { cadenceMinutes })
      await page.goto("/defence/agent?tab=setup")
      // The run's own prompt, which a scheduler of the person's own reads.
      await page.getByRole("tab", { name: "cron" }).click()
      await expect(page.getByText(`start the last ${span} before now`)).toBeVisible()
    })
  }

  test("a task run more often than hourly gets no setup prompt: the AIs' scheduled tasks run hourly at most", async ({
    page,
  }) => {
    await huntIs(page, { cadenceMinutes: 15 })
    await page.goto("/defence/agent?tab=setup")
    const setup = page.getByRole("list", { name: "Setup" })
    await expect(setup).toContainText(
      "Intrusion hunting is set to every 15 minutes, and scheduled tasks in Claude and ChatGPT run hourly at most. Set it to Every hour in step 3, or run it with cron or a systemd timer."
    )
    await expect(page.getByRole("button", { name: "Copy the intrusion hunting setup prompt" })).toHaveCount(0)
    await expect(setup).not.toContainText("Set up a scheduled task for me")
    // A scheduler of the person's own keeps it.
    await page.getByRole("tab", { name: "cron" }).click()
    await expect(page.getByRole("button", { name: "Copy the intrusion hunting prompt" })).toBeVisible()
    await expect(setup.locator("pre").last()).toContainText("*/15 * * * *")
  })

  test("the realm scope stays on every tab, as the top bar's does wide: the findings' count follows it", async ({
    page,
  }) => {
    test.skip(!isMobile(page), "the page's own scope is a phone's; wide, the top bar holds it")
    for (const tab of ["findings", "runs", "setup"]) {
      await page.goto(`/defence/agent?tab=${tab}`)
      await expect(page.getByRole("button", { name: /All realms/ })).toBeVisible()
    }
  })
})

test.describe("Network overview and Defence Intrusion Agent status", () => {
  test("Network overview omits AI agent intrusion detection and finding labels", async ({ page }) => {
    await page.goto("/network")
    const map = page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: "Network map" }) })
    await expect(map).toBeVisible()
    await expect(page.getByRole("region", { name: "AI agent intrusion detection" })).toHaveCount(0)
    await map.getByRole("button", { name: "List view" }).click()
    const office = map.getByRole("list", { name: "Nodes in office" })
    await expect(office.getByRole("button", { name: /^Open ws-ops-02/ })).toBeVisible()
    await expect(office).not.toContainText(/finding/i)
  })

  test("a user sees Network overview without agent or fleet-admin requests", async ({ page }) => {
    await asRole(page, "user")
    await page.goto("about:blank")
    const asked: string[] = []
    page.on("request", (r) => asked.push(new URL(r.url()).pathname))
    await page.goto("/network")
    await expect(page.getByRole("heading", { level: 1, name: "Network" })).toBeVisible()
    await expect(page.getByRole("heading", { name: "Network map" })).toBeVisible()
    expect(
      asked.filter((p) => p.startsWith("/api/") && /\/(findings|agent)\b/.test(p) && !p.endsWith("/findings/summary"))
    ).toEqual([])
  })

  test("a hunt that missed its check-in is overdue on Intrusion Agent", async ({ page }) => {
    await huntIs(page, { state: "overdue" })
    await page.goto("/defence/agent?tab=findings")
    await expect(page.getByText("Overdue: expected hourly")).toBeVisible()
  })

  test("PQC agent shows a single Turn on PQC agent button, omits hunt/blockNodes, and Defence runs exclude quantum-safety", async ({ page }) => {
    await page.route("**/api/guardian/agent/account", (route) =>
      route.request().method() === "GET"
        ? route.fulfill({
            json: {
              account: null,
              tasks: { hunt: false, "quantum-safety": false },
              blockNodes: false,
              pausedByTasks: false,
              expiryByAdmin: false,
              withheld: [],
              mayHold: [],
              redirectUris: [],
            } satisfies ApiAgentAccount,
          })
        : route.fallback()
    )
    await page.goto("/discover/agent")
    const turnOnButtons = page.getByRole("button", { name: "Turn on PQC agent" })
    await expect(turnOnButtons).toHaveCount(1)
    await turnOnButtons.click()
    const wizard = dialog(page, "Turn on PQC Agent")
    await expect(wizard).toBeVisible()
    await expect(wizard.getByRole("checkbox", { name: /^Intrusion hunting/ })).toHaveCount(0)
    await expect(wizard.getByRole("checkbox", { name: /^Let it block/ })).toHaveCount(0)
    await wizard.getByRole("button", { name: "Next", exact: true }).click()
    await wizard.getByRole("button", { name: "Next", exact: true }).click()
    const onReq = page.waitForRequest(
      (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/guardian/agent/tasks/quantum-safety/on"
    )
    await wizard.getByRole("button", { name: "Make the account" }).click()
    const body = (await onReq).postDataJSON() as Record<string, unknown>
    expect("blockNodes" in body).toBe(false)

    await page.goto("/defence/agent?tab=runs")
    const runs = isMobile(page) ? page.getByRole("list", { name: "Runs" }) : page.locator("table")
    await expect(runs).toContainText("Scan from ws-ops-02 continues")
    await expect(runs).not.toContainText("Inventory,")
  })

  test("Round 11: FindingBody resets state across cached findings and guards synchronous double-clicks", async ({ page }) => {
    expectRefusal(page, 500)
    const SSH_SESSIONS = "New SSH sessions from gateway-1 to office workstations"
    let findingBId = ""
    let findingAId = ""

    await page.route("**/api/guardian/realms/office/findings/*", async (route) => {
      if (route.request().method() !== "GET") return route.continue()
      const res = await route.fetch()
      const f = (await res.json()) as { id: string; title: string; previousId: string | null }
      if (f.title === SSH_SESSIONS) {
        findingBId = f.id
        return route.fulfill({ response: res, json: f })
      }
      if (f.title === PORT_SCAN) {
        findingAId = f.id
        return route.fulfill({ response: res, json: { ...f, previousId: findingBId || "earlier" } })
      }
      return route.fulfill({ response: res, json: f })
    })

    // 1. Synchronous double-click on Mark done and decision button -> POST count === 1 each.
    let markDonePosts = 0
    let statusPosts = 0
    let releaseAction: (() => void) | null = null
    let actionGate = new Promise<void>((resolve) => {
      releaseAction = resolve
    })
    let actionStatus = 200
    let releaseStatus: (() => void) | null = null
    let statusGate = new Promise<void>((resolve) => {
      releaseStatus = resolve
    })
    let statusCode = 200

    await page.route("**/api/guardian/realms/office/findings/*/actions/*/done", async (route) => {
      if (route.request().method() !== "POST") return route.continue()
      markDonePosts += 1
      await actionGate
      if (actionStatus >= 400) {
        return route.fulfill({ status: actionStatus, json: { statusCode: actionStatus, message: "Action boom from A" } })
      }
      return route.continue()
    })
    await page.route("**/api/guardian/realms/office/findings/*/status", async (route) => {
      if (route.request().method() !== "POST") return route.continue()
      statusPosts += 1
      await statusGate
      if (statusCode >= 400) {
        return route.fulfill({ status: statusCode, json: { statusCode: statusCode, message: "Status boom from A" } })
      }
      return route.continue()
    })

    await page.goto("/defence/agent?tab=findings")

    // Open finding B first so it is cached in TanStack Query.
    await openFinding(page, SSH_SESSIONS).click()
    await expect(sheet(page, SSH_SESSIONS)).toBeVisible()
    expect(findingBId).not.toBe("")
    await page.keyboard.press("Escape")
    await expect(sheet(page, SSH_SESSIONS)).toBeHidden()

    // Open finding A referencing B via previousId.
    await openFinding(page, PORT_SCAN).click()
    const sA = sheet(page, PORT_SCAN)
    await expect(sA).toBeVisible()
    expect(findingAId).not.toBe("")

    // Double-click Mark done on A (held, will return 500 after navigating to B).
    actionStatus = 500
    actionGate = new Promise<void>((resolve) => {
      releaseAction = resolve
    })
    const markStepA = sA.getByRole("list", { name: "Suggested actions" }).getByRole("listitem").filter({ hasText: "Inspect the host" })
    await markStepA.getByRole("button", { name: "Mark done" }).evaluate((el) => {
      const b = el as HTMLButtonElement
      b.focus()
      b.click()
      b.click()
    })
    await expect.poll(() => markDonePosts).toBe(1)
    await expect(sA.getByRole("button", { name: "Marking…" })).toBeVisible()

    // Double-click Resolve on A (held, will return 500 after navigating to B).
    statusCode = 500
    statusGate = new Promise<void>((resolve) => {
      releaseStatus = resolve
    })
    await sA.getByRole("button", { name: "Resolve" }).evaluate((el) => {
      const b = el as HTMLButtonElement
      b.focus()
      b.click()
      b.click()
    })
    await expect.poll(() => statusPosts).toBe(1)
    await expect(sA.getByRole("button", { name: "Resolving…" })).toBeVisible()

    // Navigate directly from A to cached B via "Follows a resolved finding".
    await sA.getByRole("link", { name: "Follows a resolved finding" }).click()
    const sB = sheet(page, SSH_SESSIONS)
    await expect(sB).toBeVisible()

    // B's buttons MUST remain enabled with no "Marking…" / "Resolving…" bleeding from A.
    await expect(sB.getByRole("button", { name: "Marking…" })).toHaveCount(0)
    await expect(sB.getByRole("button", { name: "Resolving…" })).toHaveCount(0)
    await expect(sB.getByRole("button", { name: "Mark done" })).toBeEnabled()
    await expect(sB.getByRole("button", { name: "Resolve" })).toBeEnabled()

    // Release A's 500 responses: B must NOT show A's errors.
    const failedActionResp = page.waitForResponse((r) => r.url().includes(`/findings/${findingAId}/actions/`))
    const failedStatusResp = page.waitForResponse((r) => r.url().includes(`/findings/${findingAId}/status`))
    releaseAction!()
    releaseStatus!()
    await Promise.all([failedActionResp, failedStatusResp])
    await page.evaluate(() => new Promise<void>((r) => setTimeout(() => requestAnimationFrame(() => setTimeout(r, 0)), 0)))

    await expect(sB.getByText("Action boom from A")).toHaveCount(0)
    await expect(sB.getByText("Status boom from A")).toHaveCount(0)
    expect(markDonePosts).toBe(1)
    expect(statusPosts).toBe(1)

    // 2. Post-unmount 200 OK settlement for Decision.decide suppresses toast.
    await page.keyboard.press("Escape")
    await expect(sB).toBeHidden()
    await openFinding(page, PORT_SCAN).click()
    const sA2 = sheet(page, PORT_SCAN)
    await expect(sA2).toBeVisible()
    statusCode = 200
    statusGate = new Promise<void>((resolve) => {
      releaseStatus = resolve
    })
    const okStatusRespPromise = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().includes(`/findings/${findingAId}/status`) && r.status() === 200,
    )
    await sA2.getByRole("button", { name: "Resolve" }).click()
    await expect.poll(() => statusPosts).toBe(2)
    await sA2.getByRole("link", { name: "Follows a resolved finding" }).click()
    await expect(sheet(page, SSH_SESSIONS)).toBeVisible()
    releaseStatus!()
    const okStatusResp = await okStatusRespPromise
    await okStatusResp.finished()
    await page.evaluate(() => new Promise<void>((r) => setTimeout(() => requestAnimationFrame(() => setTimeout(r, 0)), 0)))
    await expect(toast(page, `${PORT_SCAN}: resolved.`)).toHaveCount(0)
  })
})
