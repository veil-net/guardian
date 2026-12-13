import type { APIRequestContext } from "@playwright/test"

import { call } from "./support/bff"
import { docker, eventually } from "./support/docker"
import { BASE, service } from "./support/env"
import { evidence, expect, test } from "./support/fixtures"
import { Machine } from "./support/machine"
import { load, node } from "./support/state"

/**
 * An AI agent hunting over MCP, on the real fleet, with a script in the AI's
 * place. The admin turns their agent on; client then scans web's ports, opens
 * an SSH session to it, and uploads 64 MB to a port web never served; the
 * script reads the flow store through the MCP tools any client uses, and
 * writes one finding for each, with the records it rests on and the steps it
 * suggests; the console shows them, and nothing suggested has run.
 *
 * What counts as a scan, a new session or a large upload is the script's
 * judgement, as it would be the AI's: guardian has no detection rules.
 *
 * Then what the flow store holds after the run up to here: the figure
 * docs/observability.md's estimate of its size is taken from.
 */

// Each test builds on the one before: after a failure, the rest are skipped.
test.describe.configure({ mode: "serial" })

/** Ports web listens on for the scan alone, so every probe is a whole TCP session. */
const SCAN = Array.from({ length: 40 }, (_, i) => 7000 + i)
const SSH = 22
/** A port web never served before: where the upload goes. */
const SINK = 9000
const UPLOAD = 64 * 1024 * 1024

/** The agent's account, as the console showed it once: never logged, never asserted on by value. */
const agent = { clientId: "", secret: "" }
/** When the three happened: the hunt's window starts here. */
let started = ""

interface McpResult {
  isError?: boolean
  content: { type: string; text: string }[]
}

function parse<T = McpResult>(text: string): { result?: T; error?: { message: string } } {
  const trimmed = text.trim()
  if (trimmed.startsWith("{")) return JSON.parse(trimmed)
  for (const line of trimmed.split("\n")) if (line.startsWith("data:")) return JSON.parse(line.slice(5).trim())
  throw new Error("MCP answered neither JSON nor an SSE data line")
}

let rpc = 0
/** One MCP tool call, as an AI client makes it: HTTP Basic with the agent's own account. */
// The tools' answers, read as each step needs them.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function tool(request: APIRequestContext, name: string, args: object): Promise<any> {
  const res = await request.post(`${BASE}/mcp`, {
    headers: {
      Authorization: `Basic ${Buffer.from(`${agent.clientId}:${agent.secret}`).toString("base64")}`,
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    },
    data: { jsonrpc: "2.0", id: ++rpc, method: "tools/call", params: { name, arguments: args } },
    failOnStatusCode: false,
  })
  expect(res.status(), `${name} over MCP`).toBe(200)
  const body = parse(await res.text())
  if (body.error) throw new Error(`${name}: ${body.error.message}`)
  if (!body.result || body.result.isError) throw new Error(`${name}: ${body.result?.content[0]?.text ?? "no result"}`)
  return JSON.parse(body.result.content[0].text)
}

test("the admin turns their agent on, to hunt every realm", async ({ as, request }) => {
  const admin = await as("sysadmin")
  const on = await call(admin, "POST", "/agent/tasks/hunt/on", { realmScope: "all" })
  expect(on.status).toBe(200)
  expect(on.body.tasks.hunt).toBe(true)
  agent.clientId = on.body.account.clientId
  agent.secret = on.body.clientSecret
  expect(typeof agent.secret === "string" && agent.secret.length > 0, "the secret, shown once").toBe(true)

  // What its account may do is what hunting needs, and no more.
  const res = await request.post(`${BASE}/mcp`, {
    headers: {
      Authorization: `Basic ${Buffer.from(`${agent.clientId}:${agent.secret}`).toString("base64")}`,
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    },
    data: { jsonrpc: "2.0", id: ++rpc, method: "tools/list", params: {} },
  })
  const tools = (parse<{ tools: { name: string }[] }>(await res.text()).result?.tools ?? []).map((t) => t.name)
  expect(tools).toEqual(
    expect.arrayContaining([
      "search_flow_records",
      "summarize_flow_records",
      "compare_flow_windows",
      "report_finding",
      "check_in",
    ])
  )
  expect(tools).not.toContain("block_node")
  expect(tools).not.toContain("publish_migration_plan")
})

test("client scans web, opens an SSH session to it, and uploads 64 MB to a port it never served", () => {
  const web = new Machine("web")
  const client = new Machine("client")
  const ip = node("web").address
  expect(ip, "web's overlay address").toBeTruthy()
  started = new Date(Date.now() - 5_000).toISOString()

  // On web, bound to its overlay address alone: the scan's ports, an SSH banner, and a sink.
  web.must([
    "systemd-run",
    "--unit",
    "guardian-sys-scan",
    "sh",
    "-c",
    `for p in ${SCAN.join(" ")}; do socat TCP-LISTEN:$p,bind=${ip},reuseaddr,fork SYSTEM:true & done; wait`,
  ])
  web.must([
    "systemd-run",
    "--unit",
    "guardian-sys-ssh",
    "socat",
    `TCP-LISTEN:${SSH},bind=${ip},reuseaddr,fork`,
    "SYSTEM:echo SSH-2.0-OpenSSH_9.6; sleep 1",
  ])
  web.must([
    "systemd-run",
    "--unit",
    "guardian-sys-sink",
    "socat",
    "-u",
    `TCP-LISTEN:${SINK},bind=${ip},reuseaddr,fork`,
    "OPEN:/dev/null",
  ])
  for (const port of [SCAN[0], SCAN.at(-1)!, SSH, SINK])
    expect(
      web.run([
        "sh",
        "-c",
        `for i in $(seq 30); do ss -ltn | grep -q '${ip}:${port} ' && exit 0; sleep 1; done; exit 1`,
      ]).code,
      `web listens on ${port}`
    ).toBe(0)

  // From client, over the overlay.
  client.must(
    ["sh", "-c", `for p in ${SCAN.join(" ")}; do socat -T 1 /dev/null TCP:${ip}:$p,connect-timeout=2; done`],
    { timeoutMs: 180_000 }
  )
  client.must(["sh", "-c", `echo SSH-2.0-OpenSSH_9.6 | socat -T 3 - TCP:${ip}:${SSH},connect-timeout=5`])
  client.must(["sh", "-c", `head -c ${UPLOAD} /dev/zero | socat -u - TCP:${ip}:${SINK},connect-timeout=5`], {
    timeoutMs: 180_000,
  })
})

test("a scripted AI client hunts the flow store over MCP and writes a finding for each", async ({ request }) => {
  const realmId = node("client").realmId
  const clientNode = node("client").id
  const webNode = node("web").id
  const window = { realmId, from: started }

  // As the prompt says: who is observed first.
  const coverage = await tool(request, "get_observer_coverage", { realmId })
  expect(JSON.stringify(coverage)).toContain(clientNode)

  // A scan: one client reaching many ports of one server in minutes.
  const scanned: number[] = await eventually(
    "client's scan of web, in the flow store",
    async () => {
      const r = await tool(request, "summarize_flow_records", {
        ...window,
        nodes: [clientNode],
        ports: SCAN,
        groupBy: ["port"],
        limit: 500,
      })
      const ports = (r.groups as { key: { port: number | string } }[]).map((g) => Number(g.key.port))
      return ports.length >= SCAN.length * 0.75 ? ports : null
    },
    240_000,
    5_000
  )

  // A new SSH session: port 22 from client in this window, never in the hour before it.
  const fresh = await eventually(
    "client's SSH session, new against the hour before",
    async () => {
      const r = await tool(request, "compare_flow_windows", {
        ...window,
        baselineFrom: new Date(Date.parse(started) - 3_600_000).toISOString(),
        baselineTo: started,
        nodes: [clientNode],
        ports: [SSH],
        groupBy: ["node", "port"],
      })
      return (r.groups as { key: { port: number | string } }[]).find((g) => Number(g.key.port) === SSH) ?? null
    },
    240_000,
    5_000
  )
  expect(fresh).toBeTruthy()

  // A large upload: what client sent to a port it never used, whole.
  const sent: number = await eventually(
    "client's upload to web, in the flow store",
    async () => {
      const r = await tool(request, "summarize_flow_records", {
        ...window,
        nodes: [clientNode],
        ports: [SINK],
        groupBy: ["port"],
      })
      const g = (r.groups as { bytesToServer: number }[])[0]
      return g && g.bytesToServer >= UPLOAD * 0.9 ? g.bytesToServer : null
    },
    240_000,
    5_000
  )

  // The records each finding rests on, cited by id.
  const ids = async (ports: number[]) =>
    (
      (await tool(request, "search_flow_records", { ...window, nodes: [clientNode], ports, fields: ["id"], limit: 50 }))
        .records as { id: string }[]
    ).map((r) => r.id)
  const written = [
    await tool(request, "report_finding", {
      realmId,
      key: "system-scan-client-web",
      title: "Port scan of web from client",
      summary: `client reached ${scanned.length} ports of web within minutes, each for the first time.`,
      severity: "high",
      category: "scanning",
      confidence: "high",
      nodes: [clientNode, webNode],
      records: await ids(SCAN.slice(0, 50)),
      actions: [{ kind: "inspect_host", node: clientNode, reason: "Find what on client ran the scan." }],
    }),
    await tool(request, "report_finding", {
      realmId,
      key: "system-ssh-client-web",
      title: "New SSH session from client to web",
      summary: "client opened an SSH session to web; it had none in the hour before.",
      severity: "medium",
      category: "lateral-movement",
      confidence: "medium",
      nodes: [clientNode, webNode],
      records: await ids([SSH]),
      actions: [{ kind: "contact_owner", node: webNode, reason: "Ask whether this session was expected." }],
    }),
    await tool(request, "report_finding", {
      realmId,
      key: "system-upload-client-web",
      title: "Large upload from client to a port web never served",
      summary: `client sent ${Math.round(sent / 1048576)} MB to web on port ${SINK}, which it never used before.`,
      severity: "high",
      category: "exfiltration",
      confidence: "medium",
      nodes: [clientNode],
      records: await ids([SINK]),
      actions: [{ kind: "block_node", node: clientNode, reason: "Stop further uploads while it is looked at." }],
    }),
  ]
  for (const f of written) expect(f.id, "each finding written").toBeTruthy()

  const run = await tool(request, "check_in", {
    task: "hunt",
    from: started,
    to: new Date().toISOString(),
    realms: [realmId],
    recordsExamined: SCAN.length + 2,
    findingsWritten: written.length,
    summary: "A port scan, a new SSH session and a large upload, all from client to web.",
  })
  expect(run).toBeTruthy()
})

test("the console shows the three findings, and the block it suggested has not run", async ({ as }) => {
  const admin = await as("sysadmin")
  const realmId = node("client").realmId
  const { body } = await call(admin, "GET", `/findings?realm=${realmId}`)
  const TITLES = [
    "Large upload from client to a port web never served",
    "New SSH session from client to web",
    "Port scan of web from client",
  ]
  const mine = (body.findings as { title: string; category: string; status: string }[]).filter((f) =>
    TITLES.includes(f.title)
  )
  expect(mine.map((f) => [f.title, f.category, f.status]).sort()).toEqual([
    ["Large upload from client to a port web never served", "exfiltration", "open"],
    ["New SSH session from client to web", "lateral-movement", "open"],
    ["Port scan of web from client", "scanning", "open"],
  ])
  // A suggested step is never carried out: a person decides.
  expect((await call(admin, "GET", `/realms/${realmId}/blocks`)).body).toEqual([])

  await admin.goto(`/protect/agent?tab=findings&realm=${realmId}`)
  for (const title of TITLES) await expect(admin.getByRole("button", { name: `Open ${title}` })).toBeVisible()
  await expect(admin.getByText(/^Checked in/)).toBeVisible()
  await evidence(admin, "68-agent-findings")

  await admin.getByRole("button", { name: "Open Port scan of web from client" }).click()
  const sheet = admin.getByRole("dialog", { name: "Port scan of web from client" })
  await expect(sheet).toContainText("Inspect the host")
  await evidence(admin, "68-agent-finding")
})

test("what the flow store holds after the run: the figure the size estimate is taken from", () => {
  const out = docker([
    "exec",
    service("postgres"),
    "psql",
    "-U",
    "postgres",
    "-d",
    "guardian",
    "-At",
    "-F",
    " ",
    "-c",
    "select count(*), pg_total_relation_size('flow_records'), count(distinct node_id), " +
      "extract(epoch from max(end_time) - min(end_time))::int from flow_records",
  ])
  expect(out.code, out.out).toBe(0)
  const [rows, bytes, nodes, seconds] = out.out.trim().split(/\s+/).map(Number)
  expect(rows).toBeGreaterThan(0)
  const perRow = Math.round(bytes / rows)
  const perNodeDay = seconds > 0 ? Math.round((rows / nodes) * (86_400 / seconds)) : 0
  // In the run's log and its report, for docs/observability.md.
  const line = `flow store: ${rows} records from ${nodes} nodes over ${seconds} s, ${bytes} bytes on disk (${perRow} bytes a record with its indexes), ${perNodeDay} records a node a day at this rate`
  console.log(line)
  test.info().annotations.push({ type: "flow-store", description: line })
  expect(load().nodes.client).toBeTruthy()
})
