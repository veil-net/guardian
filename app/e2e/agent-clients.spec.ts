import { expect, test } from "@playwright/test"

import { cadenceOf, CLIENTS, PROMPTS, SCHEDULES } from "@/lib/guardian/agent-clients"

// Words, not a screen: one project reads them.
test.skip(({ isMobile }) => isMobile, "the same words on every screen")

/**
 * The client setup Setup shows (agreed entry 11): each tab filled in with the
 * agent's address and client id, and each schedule a line its scheduler runs
 * as written.
 */
const connection = { mcpUrl: "https://guardian.example.gov/mcp", clientId: "guardian-sa-agt03e4f" }

test("every client's setup names guardian's MCP address, and the client id where it signs in with one", () => {
  for (const c of CLIENTS) {
    const text = c.text(connection)
    expect(text).toContain(connection.mcpUrl)
    if (c.id !== "offline") expect(text).toContain(connection.clientId)
  }
})

test("Claude Code's setup keeps the secret out of the shell's history, and can be pasted again after a rotation", () => {
  const text = CLIENTS.find((c) => c.id === "claude-code")!.text(connection)
  expect(text).not.toContain("paste the secret here")
  expect(text).toContain("read -rs")
  expect(text.indexOf("claude mcp remove")).toBeGreaterThan(-1)
  expect(text.indexOf("claude mcp remove")).toBeLessThan(text.indexOf("claude mcp add"))
})

test("claude.ai's setup says to sign in with OAuth", () => {
  expect(CLIENTS.find((c) => c.id === "claude")!.text(connection)).toContain("Sign-in method OAuth")
})

test("the prompts carry their own steps, and the hunt checks in once, at the end", () => {
  expect(PROMPTS.hunt).not.toMatch(/Use guardian's hunt_intrusions prompt/)
  for (const tool of ["get_observer_coverage", "list_findings", "summarize_flow_records", "report_finding", "check_in"])
    expect(PROMPTS.hunt).toContain(tool)
  expect(PROMPTS.hunt).toContain("call check_in once")
  for (const tool of ["get_realm_migration_plan", "publish_migration_plan", "publish_report_narrative", "check_in"])
    expect(PROMPTS["quantum-safety"]).toContain(tool)
})

test("a scheduled run finds claude where its installer put it, and the plan may research the web", () => {
  const runs = [
    { task: "hunt" as const, minutes: 60 },
    { task: "quantum-safety" as const, minutes: 10080 },
  ]
  const cron = SCHEDULES.find((s) => s.id === "cron")!.text(runs)
  expect(cron).toContain('PATH="$HOME/.local/bin:$PATH" claude -p')
  const lines = cron.split("\n")
  expect(lines.find((l) => l.includes("guardian-hunt-prompt"))).not.toContain("WebSearch")
  expect(lines.find((l) => l.includes("guardian-plan-prompt"))).toContain('"mcp__guardian__*" WebSearch WebFetch')
  const systemd = SCHEDULES.find((s) => s.id === "systemd")!
  expect(systemd.text(runs)).toContain("Environment=PATH=%h/.local/bin:")
  expect(systemd.note).toContain("loginctl enable-linger")
})

test("a cadence off the list gets a cron line only where cron keeps it evenly", () => {
  expect(cadenceOf(120)).toMatchObject({ label: "Every 2 hours", cron: "0 */2 * * *", perDay: "12 runs a day" })
  expect(cadenceOf(20).cron).toBe("*/20 * * * *")
  expect(cadenceOf(45).cron).toBeNull()
  expect(cadenceOf(7 * 60).cron).toBeNull()
  expect(cadenceOf(2 * 1440).label).toBe("Every 2 days")
  const cron = SCHEDULES.find((s) => s.id === "cron")!.text([{ task: "hunt", minutes: 45 }])
  expect(cron).not.toMatch(/\*\/45/)
  expect(cron).toContain("has no cron line")
})

test("a cloud task's trigger is one its dialog offers", () => {
  const routines = SCHEDULES.find((s) => s.id === "routines")!
  expect(routines.text([{ task: "hunt", minutes: 30 }])).toContain("Schedule, Hourly (the most often it runs)")
  expect(routines.text([{ task: "hunt", minutes: 1440 }])).toContain("Schedule, Daily")
  expect(routines.text([{ task: "hunt", minutes: 360 }])).toContain("Custom, 0 */6 * * * (UTC)")
  expect(routines.text([{ task: "hunt", minutes: 360 }])).not.toContain("Every 6 hours")
})
