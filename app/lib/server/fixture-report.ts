/**
 * The readiness report as the fixture backend answers it: a thin layer over
 * `fixture-inventory.ts`, composed as the API composes its own
 * (`api/src/inventory/report.ts`) from the same reads -- each realm's
 * inventory, plan, nodes and pairs, and the fixture's endpoints and
 * certificates -- and the API's words for each finding
 * (`api/src/inventory/findings.ts`). Each read is a new report, with an id of
 * its own, as each read of the API's is a new record.
 */
import type {
  ApiCertificate,
  ApiDeadline,
  ApiEndpoint,
  ApiNode,
  ApiReadinessReport,
  ApiReportCertificate,
  ApiReportEndpoint,
  ApiReportFinding,
  ApiReportStep,
  ApiInventoryService,
  ReportDue,
  ReportSeverity,
  RiskCode,
} from "@/lib/guardian/api-types"
import { inventoryExportName } from "@/lib/guardian/exports"
import { getNow, plural } from "@/lib/guardian/format"
import {
  fixtureDeadlines,
  fixtureInventory,
  fixtureInventoryMachines,
  fixtureInventoryPlan,
  fixtureInventoryService,
  type InventoryQuery,
} from "@/lib/server/fixture-inventory"

type Scope = DeadlineScope[]
type DeadlineScope = ApiDeadline["applies"][number]

interface Spec {
  id: string
  codes: RiskCode[]
  title: string
  severity: ReportSeverity
  on: "pairs" | "endpoints" | "signatures"
  due: "now" | Scope | null
  owner: string
  description: string
  significance: string
  remediation: string
  fixCheck: string
}

const NEW_REPORT =
  "After the change, open a new report: each service leaves this finding from its next flow, and the Inventory shows what it negotiates now."

const spec = (id: string, codes: RiskCode[], title: string, severity: ReportSeverity, on: Spec["on"], due: Spec["due"], words: string[]): Spec => {
  const [owner, description, significance, remediation, fixCheck = NEW_REPORT] = words
  return { id, codes, title, severity, on, due, owner, description, significance, remediation, fixCheck }
}

/** The API's findings and their words, in its order. */
export const FINDINGS: Spec[] = [
  spec("PQ-01", ["null-cipher"], "NULL cipher suite: traffic is not encrypted", "critical", "pairs", "now", [
    "The server and the client: either can allow it.",
    "The connection negotiated a NULL cipher suite, so the traffic is at most authenticated and is never encrypted.",
    "Anyone on the network path can read the traffic as it passes. No key and no quantum computer are needed.",
    "Remove every NULL cipher suite from the server and the client so that no handshake can negotiate one, and move to TLS 1.3, whose cipher suites all encrypt.",
  ]),
  spec("PQ-02", ["legacy-tls"], "Deprecated TLS or SSL version (TLS 1.1 or older)", "critical", "pairs", "now", [
    "The server: it chose the version.",
    "The handshake negotiated TLS 1.1 or older, DTLS 1.0, or SSL. RFC 8996 deprecates TLS 1.0, TLS 1.1 and DTLS 1.0, and RFC 6176 and RFC 7568 prohibit SSL 2.0 and SSL 3.0.",
    "These versions have known weaknesses that need no quantum computer to exploit, and none of them can carry a post-quantum key exchange.",
    "Disable SSL, TLS 1.0 and TLS 1.1 on the server. Require TLS 1.2 at minimum, and offer TLS 1.3 with a hybrid ML-KEM group such as X25519MLKEM768.",
  ]),
  spec("PQ-03", ["rsa-key-transport"], "RSA key transport", "critical", "pairs", "now", [
    "The server: it chose the cipher suite.",
    "The client encrypted the session keys with the server's RSA key instead of agreeing them in an ephemeral key exchange.",
    "Anyone who obtains the server's private key, now or in the future, can decrypt every recorded session. No quantum computer is needed.",
    "Allow only ephemeral (ECDHE) cipher suites with TLS 1.2, or move to TLS 1.3 and offer X25519MLKEM768. Then remove the RSA key-transport cipher suites.",
  ]),
  spec("PQ-04", ["no-forward-secrecy"], "No forward secrecy", "critical", "pairs", "now", [
    "The server: it chose the cipher suite.",
    "The cipher suite derives its keys without an ephemeral key: static (EC)DH, a pre-shared key, Kerberos, or GOST.",
    "Anyone who later obtains the long-term key can decrypt every recorded session. No quantum computer is needed.",
    "Allow only ephemeral (ECDHE or DHE) cipher suites, or move to TLS 1.3 with a hybrid ML-KEM group.",
  ]),
  spec("PQ-05", ["anonymous"], "Unauthenticated key exchange", "critical", "pairs", "now", [
    "The server: it chose the cipher suite.",
    "The key exchange was anonymous (DH_anon or ECDH_anon), so neither end proved its identity.",
    "An attacker on the network path can sit between the two ends and read or change the traffic.",
    "Remove the anonymous cipher suites, authenticate the server with a certificate, and move to TLS 1.3.",
  ]),
  spec("PQ-06", ["ssh-sha1"], "SHA-1 SSH key exchange", "critical", "pairs", "now", [
    "The server: SSH takes the client's first choice among the methods the server allows, so the server must stop allowing these.",
    "The SSH key exchange used a SHA-1 method, such as diffie-hellman-group14-sha1, deprecated by RFC 9142.",
    "SHA-1 is broken for collision resistance, and these methods use fixed or small groups, so they are weak today, without a quantum computer.",
    "Remove the SHA-1 methods from the server's KexAlgorithms, and offer mlkem768x25519-sha256 alongside curve25519-sha256.",
  ]),
  spec("PQ-07", ["classical"], "Quantum-vulnerable key exchange (harvest now, decrypt later)", "high", "pairs", ["key-exchange"], [
    "The side the observers saw holding it back, step by step; for a tunnel that is replaced, neither.",
    "The key exchange used only quantum-vulnerable cryptography: ECDHE, DHE, an SSH or IKE group with no post-quantum component, or a WireGuard tunnel's x25519.",
    "An attacker can record this traffic now and decrypt it once a cryptographically relevant quantum computer exists. Data that must stay confidential for years is already exposed.",
    "Where the server must change, offer a hybrid ML-KEM group (X25519MLKEM768 in TLS 1.3, mlkem768x25519-sha256 in SSH). Where the client must change, update it to a version that offers one. Where the protocol cannot be upgraded (WireGuard), move the tunnel to VeilNet. The roadmap names the side for each server and application.",
  ]),
  spec("PQ-08", ["endpoint-classical"], "TLS endpoint negotiates a quantum-vulnerable key exchange", "high", "endpoints", ["key-exchange"], [
    "The server: guardian offered a post-quantum group, and the server chose a quantum-vulnerable one.",
    "Guardian's probe completed a TLS handshake with the endpoint and offered a post-quantum group, but the endpoint chose a quantum-vulnerable one.",
    "An attacker can record this traffic now and decrypt it once a cryptographically relevant quantum computer exists.",
    "Enable a hybrid ML-KEM group (X25519MLKEM768 or SecP256r1MLKEM768) on the endpoint's TLS server. Both require TLS 1.3.",
    "Probe the endpoint again from Discover, TLS endpoints. It passes once it negotiates ML-KEM.",
  ]),
  spec("PQ-09", ["not-nist"], "Post-quantum, but not a NIST standard", "medium", "pairs", ["key-exchange"], [
    "Whichever side chose the group, most often the server.",
    "The key exchange was post-quantum but not ML-KEM (FIPS 203): sntrup761, or a pre-standard Kyber draft.",
    "It is not a NIST standard, so it is not approved under FIPS 140-3. The Kyber drafts are obsolete and are being removed from clients.",
    "Offer ML-KEM instead: X25519MLKEM768 in TLS, mlkem768x25519-sha256 in SSH.",
  ]),
  spec("PQ-10", ["below-cnsa"], "Post-quantum, but below CNSA 2.0", "medium", "pairs", ["cnsa"], [
    "Whichever side chose the group, most often the server.",
    "The key exchange used ML-KEM below ML-KEM-1024, the level CNSA 2.0 requires.",
    "It is quantum-safe under NIST's guidance, but not under CNSA 2.0, which applies to national security systems.",
    "Offer an ML-KEM-1024 group: SecP384r1MLKEM1024 or MLKEM1024 in TLS, mlkem1024nistp384-sha384 in SSH.",
  ]),
  spec("PQ-11", ["classical-signature"], "Quantum-vulnerable signatures", "medium", "signatures", ["signatures"], [
    "The issuer for each certificate; the server for each endpoint.",
    "Certificates this guardian issued on quantum-vulnerable keys (RSA or ECDSA), and endpoints that negotiate a post-quantum key exchange but present a certificate with a quantum-vulnerable signature.",
    "A quantum computer could forge these signatures and impersonate what they vouch for. A signature only has to resist forgery while it is trusted, so this belongs to the later signatures phase.",
    "Re-issue each certificate on an ML-DSA key from Manage, Certificates, and serve a certificate chain signed with ML-DSA on each endpoint.",
    "A re-issued certificate leaves this finding in the next report, and an endpoint at its next probe.",
  ]),
  spec("PQ-12", ["resumed", "not-observed"], "Key exchange not observed", "informational", "pairs", null, [
    "Not yet known: a full handshake shows what, if anything, must change.",
    "No full handshake was seen: the sessions resumed earlier ones, or the observer did not see the whole handshake.",
    "These pairs' key exchange cannot be assessed until a full handshake is seen.",
    "Observe for longer, or restart the client so that it makes a full handshake.",
    "A later report rates them once a full handshake is seen.",
  ]),
  spec("PQ-13", ["unreadable"], "Encryption the observer cannot read", "informational", "pairs", null, [
    "The server's operator: only its configuration shows what it uses.",
    "The service encrypts, or may encrypt, with its application's own protocol, which the observer cannot read: SQL Server's or Oracle's; OPC UA under a security policy; PostgreSQL after a GSSAPI request (or a TLS request whose handshake was not seen, which its opening cannot tell apart); RDP with its own security; SNMPv3 with its user-based security model.",
    "Its key exchange cannot be assessed from the traffic, so it may be quantum-vulnerable and open to harvest now, decrypt later. (SNMPv3's keys are set in advance, outside any key exchange.)",
    "Check on each server which encryption it uses and with what key exchange. Where it offers TLS, move to TLS 1.3 with a hybrid ML-KEM group, which the observer can assess.",
    "These pairs stay here while they use their own encryption. A pair moved to TLS is rated from its next flow.",
  ]),
]

const SEVERITIES: ReportSeverity[] = ["critical", "high", "medium", "informational"]
const STEP_SCOPES: Record<ApiReportStep["kind"], Scope> = {
  upgrade: ["tls", "key-exchange"],
  hybrid: ["key-exchange"],
  client: ["key-exchange"],
  replace: ["key-exchange"],
  unclear: ["key-exchange"],
  reissue: ["signatures"],
}

/** A probed endpoint's rating, as the API's `assessEndpoint` makes it. */
function endpointCode(e: ApiEndpoint): RiskCode | null {
  if (e.outcome !== "holds" && e.outcome !== "fails") return null
  if (e.report?.groupClass === "classical") return "endpoint-classical"
  if (e.report?.signatureClass === "classical") return "classical-signature"
  return e.report?.groupClass === "pqc" ? "pqc" : "hybrid"
}

/** Why the report leaves something out, in the API's words (`LEFT_OUT` in its findings.ts). */
export const LEFT_OUT = {
  silentSince: (lastOn: string) => `No flow records in the reporting period; the last arrived on ${lastOn}.`,
  silentNever: "Commissioned to observe, but no flow records have arrived yet.",
  notObserving: "Commissioned without the observer, and no flow records arrived from it in the reporting period.",
  noCryptography: "No cryptographic protocol, so there is no key exchange to assess. Each is listed in the CBOM and the CSV.",
  networkFilter: "Left out by the report's network filter, which reads one network.",
  otherRealms: "Outside the selected scope: this report covers one realm.",
  noHandshake: "No handshake completed, so there was nothing to assess.",
  othersMade: "Not yours: this report lists only the TLS endpoints and certificates you made.",
}

export interface FixtureReportInput {
  nodes: ApiNode[]
  /** The realms in scope, and the active realms a one-realm report leaves out. */
  realms: { id: string; name: string; cidr: string }[]
  others: string[]
  all: boolean
  q: InventoryQuery
  endpoints: ApiEndpoint[]
  certificates: ApiCertificate[]
  /** A manager's: the TLS endpoints and certificates they made alone, which the report says it leaves the rest of out. */
  madeByOnly?: boolean
  deployment: string
  preparedBy: { username: string; role: string | null }
  /** The AI agent's sections it carries, as the API attaches its newest. */
  narrative: ApiReadinessReport["narrative"]
}

/** `GET /realms/:id/inventory/report` and `GET /inventory/report`. */
export function fixtureReport(input: FixtureReportInput): ApiReadinessReport {
  const { q } = input
  const at = new Date(getNow()).toISOString()
  const deadlines = fixtureDeadlines(q.policy)
  const due = (scopes: Scope): ApiDeadline | null =>
    deadlines.find((d) => d.applies.some((a) => scopes.includes(a))) ?? deadlines.find((d) => d.applies.includes("all")) ?? null

  const rated = input.realms.map((realm) => ({
    realm,
    view: fixtureInventory(input.nodes, realm.id, q),
    plan: fixtureInventoryPlan(input.nodes, realm.id, q),
    machines: fixtureInventoryMachines(input.nodes, realm.id, q.window, q.policy),
  }))
  const pairs = rated.flatMap(({ realm, view }) => view.services.map((row) => ({ realm, row })))

  const classical = new Set(pairs.filter((p) => p.row.riskCode === "classical").map((p) => `${p.row.server}:${p.row.port}`))
  const endpoints = input.endpoints.map((e): ApiReportEndpoint => {
    const code = endpointCode(e)
    return {
      host: e.host,
      port: e.port,
      serverName: e.serverName,
      outcome: e.outcome,
      probedAt: e.probedAt,
      version: e.report?.version ?? null,
      group: e.report?.group ?? null,
      signature: e.report?.signature ?? null,
      code,
      alsoIn: code === "endpoint-classical" && [e.host, e.serverName].some((h) => classical.has(`${h}:${e.port}`)) ? "PQ-07" : null,
    }
  })
  const live = input.certificates
    .filter((c) => c.status === "valid" || c.status === "expiring")
    .map((c) => ({
      certificate: {
        serial: c.serial,
        commonName: c.commonName,
        issuer: c.issuer,
        keyAlgorithm: c.keyAlgorithm,
        keyClass: c.keyClass,
        notAfter: c.notAfter,
        status: c.status,
      } satisfies ApiReportCertificate,
      code: (c.keyClass === "classical" ? "classical-signature" : "pqc-signature") as RiskCode,
    }))

  // The plan's steps, then guardian's own, in the plan's order.
  type Draft = { step: Omit<ApiReportStep, "id" | "findings" | "due">; pairKeys: string[]; endpointKeys: string[]; signatures: boolean }
  const drafts: Draft[] = rated.flatMap(({ realm, plan }) =>
    plan.steps.map((step) => ({
      step: {
        realm: realm.name,
        kind: step.kind,
        who: step.who,
        subject: step.subject,
        worst: step.worst,
        phase: step.phase,
        flows: step.flows,
        machines: step.machines,
        quickWin: step.quickWin,
        pairs: step.pairs,
      },
      pairKeys: step.pairs.map((p) => `${realm.id}|${p.id}`),
      endpointKeys: [],
      signatures: false,
    }))
  )
  for (const e of endpoints) {
    if (e.code !== "endpoint-classical") continue
    const key = `${e.host}:${e.port}`
    const names = [e.host, e.serverName].map((h) => `${h}:${e.port}`)
    const existing = drafts.find((d) => d.step.who === "server" && names.includes(d.step.subject))
    if (existing) existing.endpointKeys.push(key)
    else
      drafts.push({
        step: { realm: null, kind: e.version && !/1\.3$/.test(e.version) ? "upgrade" : "hybrid", who: "server", subject: key, worst: "high", phase: "later", flows: 0, machines: 0, quickWin: false, pairs: [] },
        pairKeys: [],
        endpointKeys: [key],
        signatures: false,
      })
  }
  const unsigned = live.filter((c) => c.code === "classical-signature")
  const chains = endpoints.filter((e) => e.code === "classical-signature")
  if (unsigned.length + chains.length) {
    const subject = [unsigned.length ? plural(unsigned.length, "certificate") : "", chains.length ? plural(chains.length, "endpoint") : ""]
      .filter(Boolean)
      .join(" and ")
    drafts.push({
      step: { realm: null, kind: "reissue", who: "issuer", subject, worst: "medium", phase: "signatures", flows: 0, machines: 0, quickWin: false, pairs: [] },
      pairKeys: [],
      endpointKeys: chains.map((e) => `${e.host}:${e.port}`),
      signatures: true,
    })
  }
  const rank = (w: string) => ["critical", "high", "medium"].indexOf(w)
  drafts.sort((a, b) => rank(a.step.worst) - rank(b.step.worst) || b.step.flows - a.step.flows || a.step.subject.localeCompare(b.step.subject))
  const stepId = (i: number) => `S-${String(i + 1).padStart(2, "0")}`

  const findings: ApiReportFinding[] = FINDINGS.flatMap((f): ApiReportFinding[] => {
    const mine = pairs.filter((p) => f.codes.includes(p.row.riskCode))
    const ownEndpoints = endpoints.filter((e) => e.code !== null && f.codes.includes(e.code))
    const ownCertificates = f.on === "signatures" ? live.filter((c) => f.codes.includes(c.code)) : []
    if (!mine.length && !ownEndpoints.length && !ownCertificates.length) return []
    const keys = new Set(mine.map((p) => `${p.realm.id}|${p.row.id}`))
    const endpointKeys = new Set(ownEndpoints.map((e) => `${e.host}:${e.port}`))
    const counted = ownEndpoints.filter((e) => !e.alsoIn)
    const who: ApiReportFinding["who"] = {}
    for (const { row } of mine) if (row.blocker) who[row.blocker] = (who[row.blocker] ?? 0) + 1
    if (ownCertificates.length) who.issuer = ownCertificates.length
    if (counted.length) who.server = (who.server ?? 0) + counted.length
    return [
      {
        id: f.id,
        title: f.title,
        severity: f.severity,
        guardianWide: f.on !== "pairs",
        count: mine.length + counted.length + ownCertificates.length,
        pairs: mine.length,
        endpoints: ownEndpoints.length,
        certificates: ownCertificates.length,
        nodes: new Set(mine.flatMap(({ realm, row }) => fixtureInventoryService(input.nodes, realm.id, row.id, q)?.machines.map((m) => m.nodeId) ?? [])).size,
        realms: [...new Set(mine.map((p) => p.realm.name))],
        who,
        owner: f.owner,
        steps: drafts
          .map((d, i) => ({ d, id: stepId(i) }))
          .filter(({ d }) => d.pairKeys.some((k) => keys.has(k)) || d.endpointKeys.some((k) => endpointKeys.has(k)) || (d.signatures && f.on === "signatures"))
          .map(({ id }) => id),
        due: f.due === null ? null : f.due === "now" ? "now" : due(f.due),
        description: f.description,
        significance: f.significance,
        remediation: f.remediation,
        fixCheck: f.fixCheck,
        examples: [...mine]
          .sort((a, b) => b.row.flows - a.row.flows)
          .slice(0, 3)
          .flatMap(({ realm, row }) => {
            const d = fixtureInventoryService(input.nodes, realm.id, row.id, q)
            return d
              ? [
                  {
                    realm: realm.name,
                    service: `${d.server}:${d.port}`,
                    application: d.application,
                    appProtocol: d.appProtocol,
                    riskCode: d.riskCode,
                    protocol: d.protocol,
                    tlsVersion: d.tlsVersion,
                    keyExchange: d.keyExchange,
                    group: d.group,
                    seenBy: d.machines.map((m) => m.name),
                    why: d.why,
                  },
                ]
              : []
          }),
        affected: { endpoints: ownEndpoints, certificates: ownCertificates.map((c) => c.certificate) },
        seeAlso: [...new Set(ownEndpoints.flatMap((e) => e.alsoIn ?? []))],
      },
    ]
  }).sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || a.id.localeCompare(b.id))

  const steps = drafts.map(
    ({ step }, i): ApiReportStep => ({
      ...step,
      id: stepId(i),
      findings: findings.filter((f) => f.steps.includes(stepId(i))).map((f) => f.id),
      due: step.phase === "now" ? "now" : due(STEP_SCOPES[step.kind]),
    })
  )

  const sum = <K extends string>(of: Record<K, number>[], keys: K[]) =>
    Object.fromEntries(keys.map((k) => [k, of.reduce((n, o) => n + o[k], 0)])) as Record<K, number>
  const summary = sum(
    rated.map((r) => r.view.summary),
    ["pairs", "safe", "critical", "high", "medium", "unassessed", "none", "blockedByServer", "blockedByClient", "blockedByProtocol", "blockedUnclear", "serverReady"]
  )
  const lastRecordAt = rated.map((r) => r.view.coverage.lastRecordAt).reduce<string | null>((t, x) => (x && (!t || x > t) ? x : t), null)
  const coverage = { ...sum(rated.map((r) => r.view.coverage), ["machines", "observing", "reporting"]), lastRecordAt }
  const open = Object.fromEntries(SEVERITIES.map((s) => [s, findings.filter((f) => f.severity === s).reduce((n, f) => n + f.count, 0)])) as Record<ReportSeverity, number>
  const worst = SEVERITIES.find((s) => s !== "informational" && open[s] > 0) as ApiReadinessReport["posture"]["level"] | undefined
  const safeRows: ApiInventoryService[] = pairs.filter((p) => p.row.risk === "safe").map((p) => p.row)
  const probed = endpoints.filter((e) => e.outcome === "holds" || e.outcome === "fails")
  const groups = new Map<string, number>()
  for (const s of safeRows) groups.set(s.group ?? s.keyExchange, (groups.get(s.group ?? s.keyExchange) ?? 0) + 1)
  const days = new Map<string, { pairs: number; safe: number }>()
  for (const t of rated.flatMap((r) => r.view.trend)) {
    const d = days.get(t.day) ?? { pairs: 0, safe: 0 }
    days.set(t.day, { pairs: d.pairs + t.pairs, safe: d.safe + t.safe })
  }
  const changes = (k: keyof ApiReadinessReport["changes"]) =>
    rated.flatMap(({ realm, view }) => view.changes[k].map((c) => ({ ...c, realm: realm.name }))).sort((a, b) => b.at.localeCompare(a.at))

  const exclusions: { what: string; why: string }[] = []
  for (const { realm, machines } of rated) {
    const where = input.realms.length > 1 ? ` (${realm.name})` : ""
    for (const m of machines) {
      if (m.state === "silent")
        exclusions.push({
          what: `${m.name}${where}`,
          why: m.lastRecordAt ? LEFT_OUT.silentSince(new Date(m.lastRecordAt).toUTCString().slice(5, 16).replace(/^0/, "")) : LEFT_OUT.silentNever,
        })
      else if (m.state === "not-observing") exclusions.push({ what: `${m.name}${where}`, why: LEFT_OUT.notObserving })
    }
  }
  if (summary.none) exclusions.push({ what: `${plural(summary.none, "pair")} with no cryptographic protocol`, why: LEFT_OUT.noCryptography })
  if (q.source !== "all")
    exclusions.push({ what: q.source === "interfaces" ? "Traffic on the overlay" : "Traffic on the hosts' own networks", why: LEFT_OUT.networkFilter })
  if (input.others.length)
    exclusions.push({ what: `${input.others.length === 1 ? "Realm" : "Realms"} ${input.others.join(", ")}`, why: LEFT_OUT.otherRealms })
  if (input.madeByOnly) exclusions.push({ what: "TLS endpoints and certificates other people made", why: LEFT_OUT.othersMade })
  for (const e of endpoints) {
    if (e.outcome === "unreachable") exclusions.push({ what: `${e.host}:${e.port}, unreachable at its last probe`, why: LEFT_OUT.noHandshake })
    else if (e.outcome === null) exclusions.push({ what: `${e.host}:${e.port}, not yet probed`, why: LEFT_OUT.noHandshake })
  }

  const window = { "24h": 1, "7d": 7, "30d": 30, "90d": 90 }[q.window]
  return {
    format: "guardian-readiness-report/1",
    id: crypto.randomUUID(),
    generatedAt: at,
    asOf: coverage.lastRecordAt,
    profile: { id: "us-dod", name: "US DoD" },
    marking: "CUI",
    deployment: input.deployment,
    preparedBy: input.preparedBy,
    window: q.window,
    source: q.source,
    policy: q.policy,
    period: { from: new Date(getNow() - window * 86_400_000).toISOString(), to: at },
    scope: {
      all: input.all,
      realms: input.realms,
      coverage,
      endpoints: { watched: endpoints.length, probed: probed.length },
      certificates: live.length,
      exclusions,
    },
    summary: summary as ApiReadinessReport["summary"],
    posture: { level: worst ?? "clear", open, cryptographic: summary.pairs - summary.none, safe: summary.safe },
    findings,
    steps,
    deadlines,
    actBy: actBy(due),
    other: { policy: q.policy === "nist" ? "cnsa" : "nist", pairs: rated.reduce((n, r) => n + r.plan.other.pairs, 0) },
    holding: {
      overlaySafe: safeRows.filter((s) => s.source === "overlay").length,
      groups: [...groups.entries()].map(([group, n]) => ({ group, pairs: n })).sort((a, b) => b.pairs - a.pairs || a.group.localeCompare(b.group)),
      endpoints: { holding: probed.filter((e) => e.outcome === "holds").length, probed: probed.length },
      certificates: { pqc: live.filter((c) => c.code === "pqc-signature").length, live: live.length },
    },
    changes: { becameSafe: changes("becameSafe"), regressed: changes("regressed"), noLongerObserved: changes("noLongerObserved") },
    trend: [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, d]) => ({ day, ...d })),
    compliance: COMPLIANCE,
    narrative: input.narrative,
    appendix: {
      nodes: rated.flatMap(({ realm, machines }) => machines.map((m) => ({ ...m, realm: realm.name }))),
      endpoints,
      certificates: live.map((c) => c.certificate),
      files: {
        cbom: `${inventoryExportName(input.all ? "all realms" : (input.realms[0]?.name ?? "realm"))}-cbom.json`,
        csv: input.realms.map((r) => `${inventoryExportName(r.name)}-inventory.csv`),
      },
    },
  }
}

/** The catalogue's controls calling on the inventory, probes, certificates or coverage, us-dod's NIST SP 800-53 first: a few, as the API lists them all. */
const COMPLIANCE: ApiReadinessReport["compliance"] = [
  { framework: "nist-800-53", frameworkName: "NIST SP 800-53", control: "CA-7", title: "Continuous monitoring", evidence: ["monitoring-coverage", "tls-probes"] },
  { framework: "nist-800-53", frameworkName: "NIST SP 800-53", control: "CM-8", title: "System component inventory", evidence: ["certificate-inventory", "cbom"] },
  { framework: "nist-800-53", frameworkName: "NIST SP 800-53", control: "SC-8", title: "Transmission confidentiality and integrity", evidence: ["cbom", "tls-probes"] },
  { framework: "nist-800-53", frameworkName: "NIST SP 800-53", control: "SC-13", title: "Cryptographic protection", evidence: ["cbom", "certificate-inventory"] },
  { framework: "iso27001", frameworkName: "ISO 27001", control: "8.24", title: "Cryptography is used according to defined rules", evidence: ["cbom", "certificate-inventory", "tls-probes"] },
]

/** Each severity's soonest due among the findings it rates, as the API's `actBy`. */
function actBy(due: (scopes: Scope) => ApiDeadline | null): ApiReadinessReport["actBy"] {
  const at = (d: ReportDue) => (d === "now" ? "" : (d?.at ?? "\uffff"))
  const out: ApiReadinessReport["actBy"] = { critical: null, high: null, medium: null }
  for (const f of FINDINGS) {
    if (f.severity === "informational" || f.due === null) continue
    const d: ReportDue = f.due === "now" ? "now" : due(f.due)
    if (at(d) < at(out[f.severity])) out[f.severity] = d
  }
  return out
}
