import { createHash, randomBytes } from "node:crypto"

import type { APIRequestContext } from "@playwright/test"

import { call } from "./support/bff"
import { docker, eventually } from "./support/docker"
import { BASE, service } from "./support/env"
import { evidence, expect, test } from "./support/fixtures"
import { signIn } from "./support/keycloak"
import { Machine } from "./support/machine"
import { node, person } from "./support/state"

/**
 * An AI agent hunting over MCP, on the real fleet, with a script in the AI's
 * place. The admin turns their agent on; client then scans web's ports, opens
 * an SSH session to it, and uploads 64 MB to a port web never served; the
 * script reads the flow store through the MCP tools any client uses, and
 * writes one finding for each, with the records it rests on and the steps it
 * suggests; the console shows them, and nothing suggested has run.
 *
 * Then what anchor sums up rather than records flow by flow: client scans
 * ports of web that nothing listens on, which comes back as probe summaries
 * (one, or a few where the scan's owner was found part way) and no flow records; and a node blocked from the realm keeps trying,
 * which the members' anchors report as refusals. The script finds both over
 * MCP by their kind, and the flows it read carry how each went.
 *
 * What counts as a scan, a new session or a large upload is the script's
 * judgement, as it would be the AI's: guardian has no detection rules.
 *
 * The agent's owner also links an AI client by OAuth, as Claude would: through
 * caddy's MCP address, the console's approval page signed in through Keycloak,
 * and a code redeemed with PKCE for a bearer that reaches MCP as the agent.
 *
 * Before the staged traffic, and after the run, what the flow store holds and
 * how fast it grows: the figures docs/observability.md's estimate of its size is
 * taken from (the rate from both readings, a record's own size from the growth
 * between them).
 */

// Each test builds on the one before: after a failure, the rest are skipped.
test.describe.configure({ mode: "serial" })

/** Ports web listens on for the scan alone, so every probe is a whole TCP session. */
const SCAN = Array.from({ length: 40 }, (_, i) => 7000 + i)
const SSH = 22
/** Ports nothing on web listens on: a scan of them is refused, so anchor folds it into a probe summary. */
const CLOSED = Array.from({ length: 40 }, (_, i) => 7100 + i)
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
/**
 * One MCP request, as an AI client makes it: HTTP Basic with the agent's own
 * account, or the bearer an OAuth link gave it.
 */
// The answers, read as each step needs them.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function mcp(request: APIRequestContext, method: string, params: object, authorization?: string): Promise<any> {
  const res = await request.post(`${BASE}/mcp`, {
    headers: {
      Authorization: authorization ?? `Basic ${Buffer.from(`${agent.clientId}:${agent.secret}`).toString("base64")}`,
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    },
    data: { jsonrpc: "2.0", id: ++rpc, method, params },
    failOnStatusCode: false,
  })
  expect(res.status(), `${method} over MCP`).toBe(200)
  const body = parse<unknown>(await res.text())
  if (body.error) throw new Error(`${method}: ${body.error.message}`)
  return body.result
}

/** One MCP tool call, its answer parsed. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function tool(request: APIRequestContext, name: string, args: object): Promise<any> {
  const result: McpResult | undefined = await mcp(request, "tools/call", { name, arguments: args })
  if (!result || result.isError) throw new Error(`${name}: ${result?.content[0]?.text ?? "no result"}`)
  return JSON.parse(result.content[0].text)
}

/** One MCP resource's text. */
async function resource(request: APIRequestContext, uri: string): Promise<string> {
  const result: { contents: { text: string }[] } = await mcp(request, "resources/read", { uri })
  return result.contents[0].text
}

/** The first reading this run took: a later one's growth from it is what a record costs. */
let firstReading: { rows: number; bytes: number } | undefined

/**
 * What the flow store holds, and at what rate it grows: records and bytes a
 * node a day, over every node's own span (a node commissioned late counts only
 * from its first record). A total over few records carries the empty table's
 * own index pages too, so a later reading also says what each record added
 * since the first. The figures docs/observability.md's estimate is taken from.
 */
function measure(when: string): string {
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
    "with n as (select count(*) c, greatest(extract(epoch from max(end_time) - min(end_time)), 1) s " +
      "from flow_records group by node_id) " +
      "select (select count(*) from flow_records), pg_total_relation_size('flow_records'), " +
      "count(*), coalesce(sum(c), 0), coalesce(sum(s), 0)::bigint from n",
  ])
  expect(out.code, out.out).toBe(0)
  const [rows, bytes, nodes, , nodeSeconds] = out.out.trim().split(/\s+/).map(Number)
  expect(rows, "the flow store holds the fleet's records").toBeGreaterThan(0)
  const perRow = Math.round(bytes / rows)
  const perNodeDay = Math.round((rows / nodeSeconds) * 86_400)
  const added =
    firstReading && rows > firstReading.rows
      ? Math.round((bytes - firstReading.bytes) / (rows - firstReading.rows))
      : null
  firstReading ??= { rows, bytes }
  const line =
    `flow store ${when}: ${rows} records from ${nodes} nodes, ${bytes} bytes on disk ` +
    `(${perRow} bytes a record with its indexes, the empty table's own pages included` +
    (added === null ? "" : `; ${added} bytes each record added since the first reading`) +
    `); ${perNodeDay} records and ${Math.round((perNodeDay * (added ?? perRow)) / 1048576)} MiB a node a day ` +
    `at this rate, over ${Math.round(nodeSeconds / Math.max(nodes, 1))} s of records a node on average`
  // The probe and refusal stores beside it. A run makes few of their rows, so
  // the empty tables' own pages are most of a figure a row: no measure of
  // docs/observability.md's sizes, which a fleet's own rows show.
  const kinds = docker([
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
    "select (select count(*) from probe_records), pg_total_relation_size('probe_records'), " +
      "(select count(*) from refusal_records), pg_total_relation_size('refusal_records')",
  ])
  expect(kinds.code, kinds.out).toBe(0)
  const [probes, probeBytes, refusals, refusalBytes] = kinds.out.trim().split(/\s+/).map(Number)
  const each = (n: number, b: number) => (n > 0 ? `, ${Math.round(b / n)} bytes a row with its indexes, the empty table's own pages included` : "")
  const besides =
    `; probe store: ${probes} summaries, ${probeBytes} bytes${each(probes, probeBytes)}` +
    `; refusal store: ${refusals} rows, ${refusalBytes} bytes${each(refusals, refusalBytes)}`
  // In the run's log and its report.
  console.log(line + besides)
  test.info().annotations.push({ type: "flow-store", description: line + besides })
  return line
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
  const tools = ((await mcp(request, "tools/list", {})) as { tools: { name: string }[] }).tools.map((t) => t.name)
  expect(tools).toEqual(
    expect.arrayContaining([
      "search_flow_records",
      "summarize_flow_records",
      "compare_flow_windows",
      "report_finding",
      "check_in",
      "get_last_check_in",
    ])
  )
  expect(tools).not.toContain("block_node")
  expect(tools).not.toContain("publish_migration_plan")

  // An AI client that links by OAuth finds the server through caddy, as Claude and ChatGPT do.
  const protectedResource = await request.get(`${BASE}/.well-known/oauth-protected-resource/mcp`)
  expect(protectedResource.status(), "protected-resource metadata").toBe(200)
  const issuer = (await protectedResource.json()).authorization_servers?.[0]
  expect(issuer, "it names its authorization server").toBeTruthy()
  const server = await request.get(`${BASE}/.well-known/oauth-authorization-server`)
  expect(server.status(), "authorization-server metadata").toBe(200)
  expect((await server.json()).code_challenge_methods_supported).toContain("S256")
  // The token endpoint answers through caddy: a code nobody issued is refused as OAuth says.
  const token = await request.post(`${BASE}/oauth/token`, {
    form: {
      grant_type: "authorization_code",
      code: "not-a-code",
      code_verifier: "v".repeat(43),
      redirect_uri: "https://claude.ai/api/mcp/auth_callback",
      client_id: agent.clientId,
      client_secret: agent.secret,
    },
    failOnStatusCode: false,
  })
  expect(token.status(), "a code nobody issued").toBe(400)
  expect((await token.json()).error).toBe("invalid_grant")
})

test("the flow store's size and rate before the staged traffic", () => {
  measure("before the staged traffic")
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

  // The prompt any client is handed, and the fields guide it points to.
  const prompt = await mcp(request, "prompts/get", { name: "hunt_intrusions", arguments: {} })
  expect(JSON.stringify(prompt)).toContain("check_in")
  expect(await resource(request, "guardian://flow-records/fields")).toContain("serverPort")

  // As the prompt says: who is observed first.
  const coverage = await tool(request, "get_observer_coverage", { realmId })
  expect(JSON.stringify(coverage)).toContain(clientNode)
  // The stack's metrics store, read for the capture's losses.
  expect(coverage.prometheus).toBe("ok")

  // A broad summary of the window, as the prompt asks, with no port filter: what each node reached on each port.
  type Group = { key: { node: string; port: number | string }; bytesToServer: number }
  const byNodePort = async (sort: string, limit: number): Promise<Group[]> =>
    (await tool(request, "summarize_flow_records", { ...window, groupBy: ["node", "port"], sort, limit })).groups
  // A scan: one client reaching many ports of one server in minutes.
  const scanned: number[] = await eventually(
    "client's scan of web, in a summary of the window",
    async () => {
      const ports = (await byNodePort("flows", 500))
        .filter((g) => g.key.node === clientNode)
        .map((g) => Number(g.key.port))
        .filter((p) => SCAN.includes(p))
      return ports.length >= SCAN.length * 0.75 ? ports : null
    },
    240_000,
    5_000
  )

  // A new SSH session: a node and port in this window, never in the hour before it.
  const fresh = await eventually(
    "client's SSH session, new against the hour before",
    async () => {
      const r = await tool(request, "compare_flow_windows", {
        ...window,
        baselineFrom: new Date(Date.parse(started) - 3_600_000).toISOString(),
        baselineTo: started,
        groupBy: ["node", "port"],
        limit: 500,
      })
      return (r.groups as Group[]).find((g) => g.key.node === clientNode && Number(g.key.port) === SSH) ?? null
    },
    240_000,
    5_000
  )
  expect(fresh).toBeTruthy()

  // A large upload: among the most bytes, both ways, of any node and port in the
  // window. The upload's own carrier flows (each end's host interface) rank with it.
  const sent: number = await eventually(
    "client's upload to web, among the largest of the window by bytes",
    async () => {
      const g = (await byNodePort("bytes", 50)).find((g) => g.key.node === clientNode && Number(g.key.port) === SINK)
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

  const checkedTo = new Date().toISOString()
  const run = await tool(request, "check_in", {
    task: "hunt",
    from: started,
    to: checkedTo,
    realms: [realmId],
    recordsExamined: SCAN.length + 2,
    findingsWritten: written.length,
    summary: "A port scan, a new SSH session and a large upload, all from client to web.",
  })
  expect(run).toBeTruthy()

  // Where the next run starts, read as any client reads it, with no refusal. For
  // office, where this check-in ended; for every realm, no later than that, and
  // the realm furthest behind is one never named in a check-in.
  type Next = { from: string; behind: string; run: { id: string } | null }
  const one = JSON.parse(await resource(request, `guardian://agent/last-check-in/${realmId}`))
  expect(one).not.toHaveProperty("note")
  const office: Next = one.hunt
  expect(Date.parse(office.from), "office's next run starts where its check-in ended").toBe(Date.parse(checkedTo))
  expect(office.behind).toBe(realmId)
  expect(office.run, "the check-in just made").toBeTruthy()
  const all = JSON.parse(await resource(request, "guardian://agent/last-check-in"))
  expect(all).not.toHaveProperty("note")
  const every: Next = all.hunt
  expect(
    Date.parse(every.from) < Date.parse(started),
    "a realm never named starts a cadence back: no span is skipped"
  ).toBe(true)
  expect(every.behind, "a realm never named is furthest behind").not.toBe(realmId)
  expect(every.run).toBeNull()
  // A client that reads no resources (ChatGPT) has the same answers as a tool.
  expect((await tool(request, "get_last_check_in", { realmId })).hunt).toEqual(office)
  // Every realm's `from` is a cadence back from the clock for a realm never named, worked out on each read: the rest
  // is the same, and it is no earlier than the resource's.
  const viaTool: Next = (await tool(request, "get_last_check_in", {})).hunt
  expect({ ...viaTool, from: null }).toEqual({ ...every, from: null })
  expect(Date.parse(viaTool.from)).toBeGreaterThanOrEqual(Date.parse(every.from))
  expect(Date.parse(viaTool.from)).toBeLessThan(Date.parse(started))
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
  const mine = (body.items as { title: string; category: string; status: string }[]).filter((f) =>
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

test("client scans ports of web that nothing listens on: probe summaries over MCP, and no flow records", async ({
  request,
}) => {
  const client = new Machine("client")
  const realmId = node("client").realmId
  const clientNode = node("client").id
  const ip = node("web").address!
  const from = new Date(Date.now() - 5_000).toISOString()
  // Refused by web's kernel, each in well under a second: a scan sent within a minute.
  client.run(["sh", "-c", `for p in ${CLOSED.join(" ")}; do socat -T 1 /dev/null TCP:${ip}:$p,connect-timeout=2; done`], {
    timeoutMs: 120_000,
  })

  // Reported once none has come for 60 s: as the prompt asks, by kind.
  type Probe = {
    id: string
    probeId: string
    endTime: string
    endReason: string
    direction: string
    prober: string
    addressSample: string[]
    targetPorts: number
    probes: number
    refused: number
  }
  // anchor keys an outbound summary by its owner too, which it looks up after
  // the first packet, racing web's reset: probes counted before it is found go
  // into a summary of no owner beside the owner's, and a socat gone by then is
  // named by what its cgroup still runs. So the scan is one to three summaries,
  // each reported as back-to-back intervals: read once each one's newest
  // interval has ended (not `active`) and all of them together hold the scan.
  const sum = (rows: Probe[], f: "targetPorts" | "refused") => rows.reduce((n, r) => n + (r[f] ?? 0), 0)
  const summaries = (rows: Probe[]) => {
    const newest = new Map<string, Probe>()
    for (const r of rows) {
      const seen = newest.get(r.probeId)
      if (!seen || r.endTime > seen.endTime) newest.set(r.probeId, r)
    }
    return [...newest.values()]
  }
  const probes: Probe[] = await eventually(
    "client's scan of closed ports, as probe summaries",
    async () => {
      const page = await tool(request, "search_flow_records", {
        realmId,
        from,
        kind: "probes",
        nodes: [clientNode],
        direction: "outbound",
      })
      const all = page.records as Probe[]
      const mine = all.filter((r) => r.addressSample.includes(ip))
      // Each summary's newest interval, whether it sampled web or not: an
      // unowned summary may fold client's other probes in after the scan.
      const ids = new Set(mine.map((r) => r.probeId))
      return mine.length > 0 &&
        summaries(all.filter((r) => ids.has(r.probeId))).every((r) => r.endReason !== "active") &&
        sum(mine, "refused") >= CLOSED.length * 0.75
        ? mine
        : null
    },
    240_000,
    5_000
  )
  // A few records for the scan, not a flow a port; its probes refused, nearly every port it tried counted.
  expect(summaries(probes).length, "the scan is a probe summary an owner, not a flow a port").toBeLessThanOrEqual(3)
  expect(sum(probes, "targetPorts")).toBeGreaterThanOrEqual(CLOSED.length * 0.75)
  expect(sum(probes, "refused")).toBeGreaterThanOrEqual(CLOSED.length * 0.75)
  // Its id is no flow record's: get_flow_record refuses it.
  expect(probes[0].id).toMatch(/^probe:\d+$/)

  // A summary by prober finds it too, and the scanned ports made no flow record.
  const summary = await tool(request, "summarize_flow_records", {
    realmId,
    from,
    kind: "probes",
    direction: "outbound",
    groupBy: ["node", "prober"],
  })
  expect(summary.kind).toBe("probes")
  expect((summary.groups as { key: { node: string } }[]).some((g) => g.key.node === clientNode)).toBe(true)
  const flows = await tool(request, "search_flow_records", { realmId, from, nodes: [clientNode], ports: CLOSED })
  expect(flows.records, "a refused probe makes no flow record").toEqual([])

  // The scan of open ports earlier is flows, each saying how it went: answered.
  const open = await tool(request, "search_flow_records", {
    realmId,
    from: started,
    nodes: [clientNode],
    ports: SCAN,
    fields: ["id", "outcome", "tcpFlagsToClient"],
    limit: 100,
  })
  const outcomes = new Set((open.records as { outcome: string }[]).map((r) => r.outcome))
  expect([...outcomes], "every flow says how it went").not.toContain(null)
  expect(outcomes.has("answered")).toBe(true)
  // And which TCP flags each end sent: web answered, so it acknowledged.
  expect(
    (open.records as { tcpFlagsToClient: string[] | null }[]).some((r) => r.tcpFlagsToClient?.includes("ACK")),
    "web's flags reach the store"
  ).toBe(true)

  // Coverage says client sends outcomes, and when its last probe summary came.
  const coverage = await tool(request, "get_observer_coverage", { realmId })
  const mine = (coverage.nodes as { nodeId: string; outcomes: boolean; lastProbeAt: string | null }[]).find(
    (n) => n.nodeId === clientNode
  )
  expect(mine?.outcomes).toBe(true)
  expect(mine?.lastProbeAt).toBeTruthy()

  // Cited by a saved query, with its kind: a finding's records are flow records.
  const finding = await tool(request, "report_finding", {
    realmId,
    key: "system-closed-scan-client-web",
    title: "Scan of closed ports on web from client",
    summary: `client tried ${sum(probes, "targetPorts")} ports of web that nothing listens on, in one minute.`,
    severity: "medium",
    category: "scanning",
    confidence: "high",
    nodes: [clientNode],
    queries: [
      {
        tool: "search_flow_records",
        arguments: { from, to: new Date().toISOString(), kind: "probes", nodes: [clientNode], direction: "outbound" },
        label: "client's probe summaries",
      },
    ],
  })
  expect(finding.id).toBeTruthy()
})

test("a node blocked from the realm keeps trying, and the members' refusals of it are found over MCP", async ({
  as,
  request,
}) => {
  // Up to 9 minutes of waits (the block, its refusals, the unblock), past the suite's 5.
  test.setTimeout(10 * 60_000)
  const admin = await as("sysadmin")
  const db = node("db")
  const realmId = db.realmId
  const clientAddress = node("client").address!
  const from = new Date(Date.now() - 5_000).toISOString()
  const reaches = () =>
    new Machine("client")
      .run(["sh", "-c", `printf 'hello\\n' | socat -T 3 - TCP:${db.address}:5432,connect-timeout=5`])
      .out.trim() === "hello"

  const blocked = await call(admin, "POST", `/realms/${realmId}/nodes/${db.id}/block`, {
    reason: "system suite: its refusals, for the hunt",
  })
  expect(blocked.status, JSON.stringify(blocked.body)).toBeLessThan(300)
  try {
    await eventually("client can no longer reach db", () => !reaches(), 120_000, 3_000)
    // db, told nothing, keeps trying client.
    const dbMachine = new Machine("db")
    const knock = () =>
      dbMachine.run(["sh", "-c", `for i in 1 2 3; do socat -T 2 /dev/null TCP:${clientAddress}:22,connect-timeout=3; done`])

    type Group = { key: { stage: string; reason: string | null; peer: string | null }; refusals: number }
    const groups: Group[] = await eventually(
      "client's anchor refusing db, as refusals",
      async () => {
        knock()
        const summary = await tool(request, "summarize_flow_records", {
          realmId,
          from,
          kind: "refusals",
          nodes: [node("client").id],
          reason: ["blocked"],
          groupBy: ["stage", "reason", "peer"],
        })
        expect(summary.kind).toBe("refusals")
        return (summary.groups as Group[]).length ? (summary.groups as Group[]) : null
      },
      240_000,
      10_000
    )
    expect(groups.reduce((n, g) => n + g.refusals, 0)).toBeGreaterThan(0)
    // Only db is blocked: an anchor a refusal names is db's.
    for (const g of groups) if (g.key.peer !== null) expect(g.key.peer).toBe(db.anchorId)

    // A search of them, as the agent drills down.
    const page = await tool(request, "search_flow_records", {
      realmId,
      from,
      kind: "refusals",
      reason: ["blocked"],
      fields: ["id", "stage", "reason", "count"],
    })
    expect(page.records.length).toBeGreaterThan(0)
    expect((page.records as { id: string }[]).every((r) => /^refusal:\d+$/.test(r.id))).toBe(true)
    const coverage = await tool(request, "get_observer_coverage", { realmId })
    expect(
      (coverage.nodes as { nodeId: string; lastRefusalAt: string | null }[]).find((n) => n.nodeId === node("client").id)
        ?.lastRefusalAt
    ).toBeTruthy()
  } finally {
    // Every later spec expects db as it was.
    const lifted = await call(admin, "DELETE", `/realms/${realmId}/nodes/${db.id}/block`)
    expect(lifted.status, JSON.stringify(lifted.body)).toBeLessThan(300)
    await eventually("client reaches db again", reaches, 180_000, 3_000)
  }
})

test("an AI client links by OAuth: its owner signs in on the approval page, approves, and it redeems the code with PKCE", async ({
  as,
  request,
}) => {
  const { resource: address } = await (await request.get(`${BASE}/.well-known/oauth-protected-resource/mcp`)).json()
  // As Claude sends its owner: its own return address, a PKCE challenge, a state, and the MCP address.
  const back = "https://claude.ai/api/mcp/auth_callback"
  const verifier = randomBytes(32).toString("base64url")
  const state = randomBytes(16).toString("base64url")
  const query = new URLSearchParams({
    response_type: "code",
    client_id: agent.clientId,
    redirect_uri: back,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state,
    resource: address,
  })

  // Signed out, as a person is the first time their client sends them here.
  const page = await as.signedOut("approval")
  let code = ""
  {
    // The client's return address is answered here: nothing leaves the stack.
    const returned: { url?: URL } = {}
    await page.route(`${back}**`, (route) => {
      returned.url = new URL(route.request().url())
      return route.fulfill({ status: 200, contentType: "text/plain", body: "linked" })
    })
    await page.goto(`/oauth/authorize?${query}`)
    await expect(page.getByRole("heading", { name: "Sign in to link an AI client" })).toBeVisible()
    await page.getByRole("link", { name: "Sign in", exact: true }).click()
    await signIn(page, person("sysadmin"), { atForm: true })

    // Back on the approval page, with the request as the client sent it.
    await expect(page).toHaveURL(/\/oauth\/authorize\?/)
    await expect(page.getByRole("heading", { name: "Link Claude to your agent?" })).toBeVisible()
    await page.getByRole("button", { name: "Approve link" }).click()
    await expect
      .poll(() => returned.url?.origin ?? "", { message: "sent back to the client" })
      .toBe("https://claude.ai")
    expect(returned.url!.searchParams.get("state"), "the client's own state, unchanged").toBe(state)
    code = returned.url!.searchParams.get("code") ?? ""
    expect(code.length > 0, "a code").toBe(true)
  }

  const token = (form: Record<string, string>) =>
    request.post(`${BASE}/oauth/token`, {
      form: { ...form, client_id: agent.clientId, client_secret: agent.secret },
      failOnStatusCode: false,
    })
  const redeem = {
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    redirect_uri: back,
    resource: address,
  }

  // The code, with the verifier only the client holds, is the agent's access and a refresh token.
  const issued = await token(redeem)
  expect(issued.status(), "the code redeemed").toBe(200)
  const granted = await issued.json()
  expect(granted.token_type).toBe("Bearer")
  expect(typeof granted.refresh_token === "string" && granted.refresh_token.length > 0, "a refresh token").toBe(true)
  const tools = (
    (await mcp(request, "tools/list", {}, `Bearer ${granted.access_token}`)) as {
      tools: { name: string }[]
    }
  ).tools.map((t) => t.name)
  expect(tools, "the bearer reaches MCP as the agent").toContain("search_flow_records")
  expect(tools).not.toContain("block_node")

  // A refresh is a new access token that reaches MCP; the link is on the owner's
  // links list (what their Agent page shows).
  const refreshed = await token({
    grant_type: "refresh_token",
    refresh_token: granted.refresh_token,
    resource: address,
  })
  expect(refreshed.status(), "a refresh").toBe(200)
  const renewed = await refreshed.json()
  expect(renewed.token_type).toBe("Bearer")
  expect(typeof renewed.access_token === "string" && renewed.access_token.length > 0, "a new access token").toBe(true)
  const again = (
    (await mcp(request, "tools/list", {}, `Bearer ${renewed.access_token}`)) as { tools: { name: string }[] }
  ).tools.map((t) => t.name)
  expect(again, "the refreshed bearer reaches MCP").toContain("search_flow_records")
  const admin = await as("sysadmin")
  const links = await call(admin, "GET", "/agent/account/links")
  expect(links.status).toBe(200)
  expect((links.body as { client: string }[]).map((l) => l.client)).toContain("Claude")

  // The same code again is refused, and ends the link it made: its refresh token goes with it.
  const replay = await token(redeem)
  expect(replay.status(), "a code used twice").toBe(400)
  expect((await replay.json()).error).toBe("invalid_grant")
  const after = await token({ grant_type: "refresh_token", refresh_token: granted.refresh_token, resource: address })
  expect(after.status(), "the ended link's refresh token").toBe(400)
  expect((await after.json()).error).toBe("invalid_grant")
  const left = await call(admin, "GET", "/agent/account/links")
  expect((left.body as { client: string }[]).map((l) => l.client)).not.toContain("Claude")
})

test("the flow store's size and rate after the run, staged traffic included, and a record's own size", () => {
  measure("after the run")
})
