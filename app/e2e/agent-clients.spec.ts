import { expect, test } from "@playwright/test"

import { cadenceOf, CLIENTS, promptOf, SCHEDULES, setupPromptOf } from "@/lib/guardian/agent-clients"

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
  expect(text.indexOf("claude mcp remove")).toBeGreaterThan(-1)
  expect(text.indexOf("claude mcp remove")).toBeLessThan(text.indexOf("claude mcp add"))
})

test("Claude Code's setup reads the secret from the terminal in bash and zsh alike, never the lines pasted with it", () => {
  const lines = CLIENTS.find((c) => c.id === "claude-code")!
    .text(connection)
    .split("\n")
  // One group, read whole before any of it runs: the secret cannot be taken from the next pasted line.
  expect(lines[0]).toBe("{")
  expect(lines.at(-1)).toBe("}")
  expect(lines.slice(1, -1).every((l) => l.startsWith("  "))).toBe(true)
  const text = lines.join("\n")
  // zsh's `read -p` reads from a coprocess.
  expect(text).not.toMatch(/read [^\n]*-p/)
  expect(text).toContain("IFS= read -rs GUARDIAN_AGENT_SECRET")
  // Nothing is changed without a secret, and the secret is neither exported nor kept.
  expect(text).toContain('if [ -n "$GUARDIAN_AGENT_SECRET" ]; then')
  expect(text).not.toContain("export")
  expect(text).toContain("unset GUARDIAN_AGENT_SECRET")
})

test("claude.ai's setup says to sign in with OAuth", () => {
  expect(CLIENTS.find((c) => c.id === "claude")!.text(connection)).toContain("Sign-in method OAuth")
})

test("the prompts carry their own steps, and the hunt checks in once, at the end", () => {
  const hunt = promptOf("hunt", 60)
  expect(hunt).not.toMatch(/Use guardian's hunt_intrusions prompt/)
  for (const tool of ["get_observer_coverage", "list_findings", "summarize_flow_records", "report_finding", "check_in"])
    expect(hunt).toContain(tool)
  expect(hunt).toContain("call check_in once")
  for (const tool of ["get_realm_migration_plan", "publish_migration_plan", "publish_report_narrative", "check_in"])
    expect(promptOf("quantum-safety", 10080)).toContain(tool)
})

test("the prompts carry the guards of guardian's own MCP prompts", () => {
  const hunt = promptOf("hunt", 60)
  expect(hunt).toContain("Never block a node yourself unless your account may and a person asked you to.")
  expect(hunt).toContain("reusing a key for the same thing")
  expect(hunt).toContain("one after another, not side by side")
  expect(hunt).toContain("was not hunted")
  const plan = promptOf("quantum-safety", 10080)
  // The inventory tools mark the names a remote party chose, a step's key among them.
  expect(plan).toContain("untrusted, a step's key among them; certificate names and the CBOM are not marked")
  expect(plan).toContain("Never call block_node in this task")
  // Its check-in's span, which check_in requires.
  expect(plan).toMatch(
    /check_in, with task quantum-safety: to the inventory's coverage\.lastRecordAt .* from 7 days before/
  )
  expect(plan).toContain("findingsWritten 0")
  // Guardian's plan prompt takes one realm, so it gives these steps a realm at a time.
  expect(plan).toContain("for one realm at a time")
  expect(plan).not.toContain("the same steps")
})

test("a hunt starts where guardian says the next run does, and one cadence back, an hour at least, where it cannot read that", () => {
  expect(promptOf("hunt", 60)).toContain("guardian://agent/last-check-in")
  // ChatGPT reads no resources: the same answer is a tool.
  expect(promptOf("hunt", 60)).toContain("get_last_check_in")
  expect(promptOf("hunt", 60)).toContain("start the last hour before now")
  // A cloud task runs hourly at most: a shorter span would leave the rest of each hour unhunted.
  expect(promptOf("hunt", 15)).toContain("start the last hour before now")
  expect(promptOf("hunt", 30)).toContain("start the last hour before now")
  expect(promptOf("hunt", 15)).not.toContain("minutes before now")
  expect(promptOf("hunt", 360)).toContain("start the last 6 hours before now")
  expect(promptOf("hunt", 1440)).toContain("start the last day before now")
  expect(promptOf("hunt", 10080)).toContain("start the last week before now")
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

test("a scheduler of the person's own is one that reads the run's prompt from a file: a cloud task is the setup prompt's", () => {
  expect(SCHEDULES.map((s) => s.id)).toEqual(["cron", "systemd"])
})

test("a setup prompt asks the AI to schedule the task, carrying what each run does word for word", () => {
  for (const [task, minutes] of [
    ["hunt", 60],
    ["quantum-safety", 10080],
  ] as const) {
    const setup = setupPromptOf(task, minutes)
    // The run's own prompt, whole, between marks the AI keeps it inside.
    expect(setup).toContain(`"""\n${promptOf(task, minutes)}\n"""`)
    // A summary of the run's prompt would drop its guards: it is kept as written.
    expect(setup).toContain(
      "Save the text between the marks as the task's instructions, word for word: don't shorten or rewrite it."
    )
    // A task made in a repository clones it every run, and stops without GitHub.
    expect(setup).toMatch(
      /^Set up a scheduled task for me that runs on its own, with nobody watching\. It needs no repository\./
    )
    // A scheduled run cannot wait for anyone, nor can a setup that guessed: it is shown first, then tried.
    expect(setup).toContain("If the task can't use the guardian connector, tell me and stop.")
    expect(setup).toContain("If any of its tools asks before it runs, tell me, since a scheduled run can't wait for my answer.")
    expect(setup).toContain("Show me the task before you save it.")
    expect(setup).toContain("run it once now if you can")
  }
  expect(setupPromptOf("hunt", 60)).toContain("Name: guardian: intrusion hunting\n")
  expect(setupPromptOf("hunt", 60)).toContain("Tools: the guardian connector.")
  expect(setupPromptOf("quantum-safety", 10080)).toContain("Name: guardian: quantum-safety plan\n")
  // The plan's research reads vendors' pages.
  expect(setupPromptOf("quantum-safety", 10080)).toContain("Tools: the guardian connector, and web search")
})

test("a setup prompt asks for the task's own cadence, and for the nearest the AI can keep where it can't", () => {
  expect(setupPromptOf("hunt", 60)).toContain("How often: every hour\n")
  expect(setupPromptOf("hunt", 360)).toContain("How often: every 6 hours\n")
  expect(setupPromptOf("hunt", 1440)).toContain("How often: every day\n")
  expect(setupPromptOf("quantum-safety", 10080)).toContain("How often: every week\n")
  expect(setupPromptOf("hunt", 2 * 1440)).toContain("How often: every 2 days\n")
  expect(setupPromptOf("hunt", 90)).toContain("How often: every 90 minutes\n")
  // A slower schedule can leave the task overdue, and a gap where a run falls back one cadence.
  expect(setupPromptOf("hunt", 360)).toContain(
    "If you can't run it every 6 hours, tell me and suggest the nearest schedule you can that runs at least as often."
  )
})
