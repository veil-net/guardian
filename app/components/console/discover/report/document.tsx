"use client"

import * as React from "react"
import { cn } from "cn"

import { DeadlineLine, safePct, TrendChart } from "@/components/console/inventory/charts"
import { MACHINE_STATE, POLICY_LABEL, SOURCE_LABEL, WINDOW_WORDS } from "@/components/console/inventory/vocabulary"
import { MixBar, MixLegend, ToneMark } from "@/components/console/primitives"
import { cell, dueWords, FindingDetails, FindingsSummary, head, ScrollBox, SEVERITY_TONE, SEVERITY_WORD, StepAction } from "@/components/console/discover/report/findings"
import { OUTCOME_LABEL } from "@/components/console/certificates/vocabulary"
import { PrintFrame } from "@/components/console/discover/report/print"
import { NarrativeSections } from "@/components/console/discover/agent-analysis"
import type { ApiReadinessReport } from "@/lib/guardian/api-types"
import { roleWord } from "@/components/console/manage/vocabulary"
import { fdate, ftime, listWords, pct, plural } from "@/lib/guardian/format"
import type { Tone } from "@/lib/guardian/tone"

/**
 * The readiness report as one document, on screen and on paper: the API's
 * answer laid out, its marking at its top and foot (every printed page's, in
 * print), a cover with its designation, document control, then the numbered
 * sections. A document is the exception to the console's short helper text:
 * it is read whole, and printed.
 */

/** "office", "all realms": what the report covers. */
export const scopeName = (r: ApiReadinessReport) => (r.scope.all ? "all realms" : (r.scope.realms[0]?.name ?? "no realm"))

/** "QR-7c1e2a90": the report's id, short, as each printed page's foot carries it. */
export const shortId = (id: string) => `QR-${id.slice(0, 8)}`

const at = (iso: string) => `${fdate(iso)}, ${ftime(iso).split(" ").at(-1)} UTC`

function Marking({ marking }: { marking: string }) {
  return (
    <p role="note" aria-label="Marking" className="border-y border-foreground py-1 text-center text-xs font-semibold tracking-widest print:hidden">
      {marking}
    </p>
  )
}

function Section({ id, title, className, children }: { id: string; title: string; className?: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className={cn("flex flex-col gap-3", className)}>
      <h2 id={id} className="text-xl font-semibold">
        {title}
      </h2>
      {children}
    </section>
  )
}

function Rows({ rows, label }: { rows: [string, React.ReactNode][]; label: string }) {
  return (
    <table className="w-full border-collapse text-sm" aria-label={label}>
      <tbody>
        {rows.map(([k, v]) => (
          <tr key={k}>
            <th scope="row" className={cn(head, "w-44 font-medium max-sm:w-32")}>
              {k}
            </th>
            <td className={cn(cell, "wrap-anywhere")}>{v}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export function ReportDocument({ report: r, preparer }: { report: ApiReadinessReport; preparer: string | null }) {
  const name = scopeName(r)
  const title = `Post-quantum readiness assessment: ${name}`
  const prepared = preparer ? `${preparer} (${r.preparedBy.username})` : r.preparedBy.username
  const preparedBy = r.preparedBy.role ? `${prepared}, ${roleWord(r.preparedBy.role)}` : prepared
  const network = r.source === "all" ? "all traffic" : SOURCE_LABEL[r.source]
  const scopeWords = `${r.scope.all ? "Every realm" : `Realm ${name}`} · ${network}`
  const share = pct(r.posture.safe, r.posture.cryptographic)
  const period = `${fdate(r.period.from)} to ${fdate(r.period.to)}`
  const urgent = r.steps.slice(0, 3)
  const wide = guardianWide(r)

  return (
    <article aria-label="Readiness report" data-report className="mx-auto w-full max-w-4xl bg-card ring-1 ring-foreground/10 print:max-w-none print:bg-transparent print:ring-0">
      <PrintFrame marking={r.marking}>
        <div className="flex flex-col gap-8 p-10 max-sm:gap-6 max-sm:px-4 max-sm:py-5 print:p-0">
          <Marking marking={r.marking} />

          {/* The cover: what it is, and its designation. */}
          <header className="flex flex-col gap-5 print:break-after-page">
            <div>
              <div className="text-xs tracking-wider text-muted-foreground uppercase">{r.deployment} · guardian · Discover</div>
              <h1 className="mt-1.5 text-3xl font-semibold tracking-tight max-sm:text-2xl">{title}</h1>
              <p className="mt-2 text-foreground/60">
                Observed traffic of {period}, rated under the {POLICY_LABEL[r.policy]} policy.
              </p>
            </div>
            <div role="group" aria-label="Designation">
            <dl className="grid border sm:grid-cols-2">
              {(
                [
                  ["Marking", r.marking, false],
                  ["Prepared for", r.deployment, false],
                  ["Prepared by", preparedBy, false],
                  ["Generated", at(r.generatedAt), false],
                  ["Report ID", r.id, true],
                  ["Scope", scopeWords, false],
                  ["Policy and profile", `${POLICY_LABEL[r.policy]} · ${r.profile.name}`, false],
                ] as const
              ).map(([k, v, mono]) => (
                <div key={k} className="border-b px-3.5 py-2.5 sm:odd:border-r sm:odd:last:col-span-2 sm:odd:last:border-r-0">
                  <dt className="text-xs text-muted-foreground">{k}</dt>
                  <dd data-report-id={k === "Report ID" || undefined} className={cn("mt-0.5 text-sm wrap-anywhere", mono && "font-mono")}>
                    {v}
                  </dd>
                </div>
              ))}
            </dl>
            </div>
            <p className="max-w-2xl text-xs text-foreground/60">
              A point-in-time assessment of the cryptography this guardian&apos;s conflux observers saw on the network. It rates observed
              traffic, not data at rest or systems no observer reached; section 2 says what was in scope and what was not.
            </p>
          </header>

          <Section id="control" title="Document control">
            <Rows
              label="Document control"
              rows={[
                ["Title", title],
                ["Report ID", <span key="id" data-report-id className="font-mono">{`${r.id} (${r.format})`}</span>],
                ["Generated by", preparedBy],
                ["Generated", `${at(r.generatedAt)}${r.asOf ? ` · data as of ${at(r.asOf)}` : " · no flow record in scope"}`],
                ["Deployment", `${r.deployment} · profile ${r.profile.name} · marking ${r.marking}`],
                ["Distribution", "As the marking allows."],
                ["Access record", "Each copy opened is logged under its own ID in guardian's evidence downloads."],
              ]}
            />
          </Section>

          <Section id="summary" title="1 · Executive summary">
            <div role="note" aria-label="Overall rating" className={cn("flex items-start gap-3 border px-4 py-3", POSTURE_TINT[r.posture.level])}>
              <ToneMark tone={POSTURE_TONE[r.posture.level]} className="mt-1.5" />
              <p className="text-sm">
                <strong>Overall rating: {r.posture.level === "clear" ? "Clear" : SEVERITY_WORD[r.posture.level]}.</strong> {verdict(r, name, wide)}
              </p>
            </div>
            <p className="text-sm">{[pairWords(r, share), wideWords(wide), "The overall rating is the severity of the worst open finding."].filter(Boolean).join(" ")}</p>
            <div role="group" aria-label="Figures">
            <dl className="grid grid-cols-3 border max-sm:grid-cols-2">
              {(
                [
                  ["Service pairs", String(r.summary.pairs), undefined, undefined],
                  r.posture.cryptographic ? ["Quantum-safe", `${share}%`, "ok", undefined] : ["Quantum-safe", "—", undefined, undefined],
                  ...LEVELS.map((s) => [SEVERITY_WORD[s], String(r.posture.open[s]), SEVERITY_TONE[s], parts(r.summary[s], wide[s])] as const),
                  ["Nodes reporting", `${r.scope.coverage.reporting} of ${r.scope.coverage.machines}`, undefined, undefined],
                ] as [string, string, Tone | undefined, string | undefined][]
              ).map(([k, v, tone, of]) => (
                <div key={k} className="border-r border-b px-3.5 py-2.5">
                  <dt className="text-xs text-muted-foreground">{k}</dt>
                  <dd className="mt-0.5">
                    <span className="flex items-center gap-1.5 text-2xl font-semibold tabular-nums">
                      <ToneMark tone={tone} />
                      {v}
                    </span>
                    {of && <span className="block text-xs text-foreground/60">{of}</span>}
                  </dd>
                </div>
              ))}
            </dl>
            </div>
            <div className="flex flex-col gap-2">
              <div className="text-xs text-muted-foreground">Service pairs by rating</div>
              <MixBar
                label={`${r.summary.critical} critical, ${r.summary.high} high, ${r.summary.medium} medium, ${r.summary.safe} quantum-safe, ${r.summary.unassessed} not assessed`}
                parts={[
                  { key: "critical", value: r.summary.critical, tone: "bad" },
                  { key: "high", value: r.summary.high, tone: "warn" },
                  { key: "medium", value: r.summary.medium, tone: "default" },
                  { key: "safe", value: r.summary.safe, tone: "ok" },
                  { key: "unassessed", value: r.summary.unassessed, tone: "muted" },
                ]}
              />
              <MixLegend
                parts={[
                  { key: "critical", label: "Critical", value: r.summary.critical, tone: "bad" },
                  { key: "high", label: "High", value: r.summary.high, tone: "warn" },
                  { key: "medium", label: "Medium", value: r.summary.medium, tone: "default" },
                  { key: "safe", label: "Quantum-safe", value: r.summary.safe, tone: "ok" },
                  { key: "unassessed", label: "Not assessed", value: r.summary.unassessed, tone: "muted" },
                ]}
              />
            </div>
            <div className="grid gap-6 sm:grid-cols-2">
              <div>
                <h3 className="mb-2 text-sm font-semibold">Top priorities</h3>
                {urgent.length ? (
                  <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-sm">
                    {urgent.map((s) => (
                      <li key={s.id}>
                        <strong className="font-medium">{dueWords(s.due)}:</strong> <StepAction step={s} />{" "}
                        <span className="text-foreground/60">
                          {s.id}
                          {s.findings.length ? `, ${s.findings.join(", ")}` : ""}
                          {s.quickWin ? " · quick win" : ""}
                        </span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="text-sm">Nothing: no step is needed.</p>
                )}
              </div>
              <div>
                <h3 className="mb-2 text-sm font-semibold">Already in good shape</h3>
                <ul className="flex list-disc flex-col gap-1.5 pl-5 text-sm">
                  <li>
                    {plural(r.posture.safe, "pair")} {r.posture.safe === 1 ? "negotiates" : "negotiate"} ML-KEM
                    {r.holding.groups.length ? ` (${r.holding.groups.map((g) => g.group).join(", ")})` : ""}
                    {r.holding.overlaySafe ? `, ${r.holding.overlaySafe} of them on the overlay` : ""}.
                  </li>
                  <li>
                    {r.holding.certificates.pqc} of {plural(r.holding.certificates.live, "live certificate")} issued here{" "}
                    {r.holding.certificates.pqc === 1 ? "uses" : "use"} ML-DSA keys.
                  </li>
                  <li>
                    {r.holding.endpoints.holding} of {plural(r.holding.endpoints.probed, "probed TLS endpoint")}{" "}
                    {r.holding.endpoints.holding === 1 ? "holds" : "hold"} a post-quantum key exchange.
                  </li>
                </ul>
              </div>
            </div>
            <div>
              <h3 className="mb-2 text-sm font-semibold">Deadlines that apply ({r.profile.name} profile)</h3>
              <p className="text-sm">
                {r.deadlines.map((d) => `${d.source}: ${d.label}, ${d.text}`).join("; ")}. Section 5 places each step against them.
              </p>
            </div>
            {/* Beside the computed figures, never in place of them: the agent's newest sections, labelled as its own. */}
            {r.narrative && (
              <section aria-labelledby="summary-agent" className="flex flex-col gap-2 border px-4 py-3 print:break-inside-avoid">
                <h3 id="summary-agent" className="text-sm font-semibold">
                  The AI agent&apos;s analysis
                </h3>
                <NarrativeSections narrative={r.narrative} heading="h4" />
              </section>
            )}
          </Section>

          <Section id="scope" title="2 · Scope and method" className="print:break-before-page">
            <h3 className="text-sm font-semibold">In scope</h3>
            <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
              {r.scope.realms.map((realm) => (
                <li key={realm.id}>
                  Realm {realm.name} (<span className="font-mono">{realm.cidr}</span>)
                </li>
              ))}
              <li>
                {plural(r.scope.coverage.machines, "node")}, {r.scope.coverage.observing} with the observer on and {r.scope.coverage.reporting}{" "}
                reporting in the window.
              </li>
              <li>
                Traffic {r.source === "all" ? "on the hosts' own networks and on the overlay" : `on the ${SOURCE_LABEL[r.source]}`}, {period} (
                {WINDOW_WORDS[r.window]}).
              </li>
              <li>
                Guardian-wide: {plural(r.scope.endpoints.watched, "TLS endpoint")} watched, {r.scope.endpoints.probed} probed, and{" "}
                {plural(r.scope.certificates, "live certificate")} guardian&apos;s authorities issued.
              </li>
            </ul>
            <h3 className="text-sm font-semibold">Out of scope</h3>
            {r.scope.exclusions.length ? (
              <ScrollBox>
                <table className="w-full border-collapse text-sm" aria-label="Out of scope">
                  <thead>
                    <tr>
                      <th scope="col" className={head}>Excluded</th>
                      <th scope="col" className={head}>Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.scope.exclusions.map((e) => (
                      <tr key={e.what} className="break-inside-avoid">
                        <td className={cn(cell, "wrap-anywhere")}>{e.what}</td>
                        <td className={cell}>{e.why}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollBox>
            ) : (
              <p className="text-sm">Nothing was left out.</p>
            )}
            <h3 className="text-sm font-semibold">Method</h3>
            <p className="text-sm">
              Passive observation: each node&apos;s conflux observer reads the handshakes its host carries (TLS, DTLS, QUIC, SSH, IKEv2,
              OpenVPN and others) and sends one record per flow to this guardian, which keeps 90 days. No traffic is decrypted or replayed and
              no payload is kept. Active probing: guardian completes a TLS handshake with each watched endpoint every six hours and records
              what it negotiated. Every pair is rated by its own cryptography, never by the overlay that carries it.
            </p>
            <h3 className="text-sm font-semibold">Rating criteria ({POLICY_LABEL[r.policy]} policy)</h3>
            <ScrollBox>
              <table className="w-full border-collapse text-sm" aria-label="Rating criteria">
                <thead>
                  <tr>
                    <th scope="col" className={head}>Severity</th>
                    <th scope="col" className={head}>Criteria</th>
                    <th scope="col" className={head}>Fix by</th>
                  </tr>
                </thead>
                <tbody>
                  {[
                    [
                      "Critical",
                      "A NULL cipher, TLS 1.1 or older, RSA key transport, no forward secrecy, an anonymous exchange or a SHA-1 SSH key exchange: weak today, without a quantum computer.",
                      dueWords(r.actBy.critical),
                    ],
                    [
                      "High",
                      "A quantum-vulnerable key exchange: traffic recorded now can be decrypted once a quantum computer exists (harvest now, decrypt later).",
                      dueWords(r.actBy.high),
                    ],
                    [
                      "Medium",
                      `Post-quantum but not a NIST standard${r.policy === "cnsa" ? ", or below CNSA 2.0's ML-KEM-1024" : ""}; or a quantum-vulnerable signature on a certificate or an endpoint.`,
                      dueWords(r.actBy.medium),
                    ],
                    ["Quantum-safe", "ML-KEM, alone or in a hybrid with a quantum-vulnerable group such as x25519.", "Keep"],
                    ["Informational", "No key exchange was seen, such as a resumed session, or one could not be read, under an application's own encryption.", "Observe longer, or check the server"],
                  ].map(([s, when, act]) => (
                    <tr key={s} className="break-inside-avoid">
                      <td className={cn(cell, "font-medium")}>{s}</td>
                      <td className={cell}>{when}</td>
                      <td className={cell}>{act}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollBox>
            <h3 className="text-sm font-semibold">Limitations</h3>
            <p className="text-sm">
              A point-in-time view: a service that sent nothing in the window is not here, and one a node no longer observes keeps only its
              last record. Results are as good as the observers&apos; coverage, stated above.
            </p>
          </Section>

          <Section id="findings" title="3 · Findings summary">
            <p className="text-sm text-foreground/60">Ordered by severity. Each is numbered by what the risk rules decided, and set out in full in section 4.</p>
            <FindingsSummary report={r} />
          </Section>

          {r.findings.length > 0 && (
            <Section id="detail" title="4 · Detailed findings">
              <FindingDetails report={r} />
            </Section>
          )}

          <Section id="roadmap" title="5 · Remediation roadmap" className="print:break-before-page">
            <div className="max-sm:hidden print:block!">
              <DeadlineLine deadlines={r.deadlines} today="Now" />
            </div>
            <ol aria-label="Deadlines" className="flex flex-col gap-3 text-sm sm:hidden print:hidden">
              <li className="flex gap-3">
                <span aria-hidden className="mt-1.5 size-2.5 shrink-0 bg-destructive" />
                <span>
                  <strong className="font-semibold">Now</strong> · critical findings
                </span>
              </li>
              {r.deadlines.map((d) => (
                <li key={d.key} className="flex gap-3">
                  <span aria-hidden className="mt-1.5 size-2.5 shrink-0 bg-foreground" />
                  <span>
                    <strong className="font-semibold">{d.text}</strong> · {d.label}
                    <span className="block text-xs text-foreground/60">{d.source}</span>
                  </span>
                </li>
              ))}
            </ol>
            {r.steps.length ? (
              <ScrollBox>
                <table className="w-full border-collapse text-sm" aria-label="Steps">
                  <thead>
                    <tr>
                      <th scope="col" className={head}>Step</th>
                      <th scope="col" className={head}>Action</th>
                      <th scope="col" className={head}>Who</th>
                      <th scope="col" className={head}>Fixes</th>
                      <th scope="col" className={head}>By</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.steps.map((s) => (
                      <tr key={s.id} className="break-inside-avoid">
                        <td className={cn(cell, "font-mono whitespace-nowrap")}>{s.id}</td>
                        <td className={cn(cell, "wrap-anywhere")}>
                          <StepAction step={s} />
                          {s.quickWin ? " (quick win: its server already negotiates post-quantum)" : ""}
                          {s.realm && r.scope.realms.length > 1 ? <span className="text-foreground/60"> · {s.realm}</span> : null}
                        </td>
                        <td className={cell}>{s.who === "unclear" ? "Undetermined" : s.who.charAt(0).toUpperCase() + s.who.slice(1)}</td>
                        <td className={cn(cell, "font-mono")}>{s.findings.join(", ") || "—"}</td>
                        <td className={cell}>{dueWords(s.due)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollBox>
            ) : (
              <p className="text-sm">No step: nothing in scope is at risk.</p>
            )}
            {r.other.pairs > 0 && (
              <p className="text-sm">
                Under the {POLICY_LABEL[r.other.policy]} policy, {plural(r.other.pairs, "more pair")} would{" "}
                {r.other.policy === "cnsa" ? "need to move: CNSA 2.0 requires ML-KEM-1024." : "pass: NIST / OMB accepts ML-KEM-768."}
              </p>
            )}
          </Section>

          <Section id="controls" title="6 · Controls this evidence serves">
            <p className="text-sm text-foreground/60">
              From guardian&apos;s control catalogue, the profile&apos;s framework first. This is guardian&apos;s mapping, which your assessor
              reviews for your own audit; it claims no control met.
            </p>
            <ScrollBox>
              <table className="w-full border-collapse text-sm" aria-label="Controls">
                <thead>
                  <tr>
                    <th scope="col" className={head}>Framework</th>
                    <th scope="col" className={head}>Requirement</th>
                    <th scope="col" className={head}>Evidence here</th>
                  </tr>
                </thead>
                <tbody>
                  {r.compliance.map((c) => (
                    <tr key={`${c.framework}:${c.control}`} className="break-inside-avoid">
                      <td className={cell}>{c.frameworkName}</td>
                      <td className={cell}>
                        <span className="font-mono">{c.control}</span> · {c.title}
                      </td>
                      <td className={cell}>{c.evidence.map((e) => EVIDENCE[e] ?? e).join(", ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollBox>
          </Section>

          <Section id="changes" title="7 · Changes in the window">
            <p className="text-sm">
              {plural(r.changes.becameSafe.length, "pair")} became quantum-safe, {r.changes.regressed.length} regressed and{" "}
              {r.changes.noLongerObserved.length} {r.changes.noLongerObserved.length === 1 ? "was" : "were"} no longer observed. A pair no
              longer observed is never counted as fixed.
            </p>
            {r.changes.regressed.length > 0 && (
              <ul className="flex list-disc flex-col gap-1 pl-5 text-sm" aria-label="Regressed">
                {r.changes.regressed.map((c) => (
                  <li key={`${c.realm}|${c.id}`}>
                    <span className="font-mono">
                      {c.server}:{c.port}
                    </span>
                    {c.application ? ` · ${c.application}` : ""}, regressed on {fdate(c.at)}
                    {r.scope.realms.length > 1 ? ` (${c.realm})` : ""}
                  </li>
                ))}
              </ul>
            )}
            {r.trend.some((t) => safePct(t) !== null) && (
              <figure>
                <figcaption className="mb-1 text-xs text-muted-foreground">Quantum-safe share of the pairs seen each day</figcaption>
                <ScrollBox>
                  <div className="w-xl">
                    <TrendChart trend={r.trend} />
                  </div>
                </ScrollBox>
              </figure>
            )}
          </Section>

          <Section id="appendix-a" title="Appendix A · Coverage">
            <ScrollBox>
              <table className="w-full border-collapse text-sm" aria-label="Node coverage">
                <thead>
                  <tr>
                    <th scope="col" className={head}>Node</th>
                    {r.scope.realms.length > 1 && <th scope="col" className={head}>Realm</th>}
                    <th scope="col" className={head}>Observer</th>
                    <th scope="col" className={cn(head, "text-right")}>Records</th>
                    <th scope="col" className={head}>Last record</th>
                    <th scope="col" className={cn(head, "text-right")}>Quantum-safe</th>
                  </tr>
                </thead>
                <tbody>
                  {r.appendix.nodes.map((n) => (
                    <tr key={n.nodeId} className="break-inside-avoid">
                      <td className={cn(cell, "font-mono")}>{n.name}</td>
                      {r.scope.realms.length > 1 && <td className={cell}>{n.realm}</td>}
                      <td className={cell}>{MACHINE_STATE[n.state]?.label ?? n.state}</td>
                      <td className={cn(cell, "text-right font-mono tabular-nums")}>{n.records.toLocaleString("en")}</td>
                      <td className={cell}>{n.lastRecordAt ? ftime(n.lastRecordAt) : "—"}</td>
                      <td className={cn(cell, "text-right font-mono tabular-nums")}>{n.safePct === null ? "—" : `${n.safePct}%`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollBox>
            {r.appendix.endpoints.length > 0 && (
              <ScrollBox>
                <table className="w-full border-collapse text-sm" aria-label="TLS endpoints">
                  <thead>
                    <tr>
                      <th scope="col" className={head}>Endpoint</th>
                      <th scope="col" className={head}>Last probe</th>
                      <th scope="col" className={head}>Negotiated</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.appendix.endpoints.map((e) => (
                      <tr key={`${e.host}:${e.port}`} className="break-inside-avoid">
                        <td className={cn(cell, "font-mono wrap-anywhere")}>
                          {e.host}:{e.port}
                        </td>
                        <td className={cell}>
                          {e.outcome ? OUTCOME_LABEL[e.outcome] : "Not yet probed"}
                          {e.probedAt ? `, ${ftime(e.probedAt)}` : ""}
                        </td>
                        <td className={cn(cell, "font-mono wrap-anywhere")}>{[e.version, e.group, e.signature].filter(Boolean).join(" · ") || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollBox>
            )}
            {r.appendix.certificates.length > 0 && (
              <ScrollBox>
                <table className="w-full border-collapse text-sm" aria-label="Live certificates">
                  <thead>
                    <tr>
                      <th scope="col" className={head}>Certificate</th>
                      <th scope="col" className={head}>Key</th>
                      <th scope="col" className={head}>Issuer</th>
                      <th scope="col" className={head}>Until</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.appendix.certificates.map((c) => (
                      <tr key={c.serial} className="break-inside-avoid">
                        <td className={cn(cell, "font-mono wrap-anywhere")}>{c.commonName}</td>
                        <td className={cell}>
                          {c.keyAlgorithm} · {c.keyClass === "pqc" ? "post-quantum" : "quantum-vulnerable"}
                        </td>
                        <td className={cell}>{c.issuer}</td>
                        <td className={cell}>{fdate(c.notAfter)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollBox>
            )}
          </Section>

          <Section id="appendix-b" title="Appendix B · The full pair list">
            <p className="text-sm">
              All {plural(r.summary.pairs, "pair")}, with their evidence, are in the files kept beside this report. Download them from Discover,
              Reports, for the same scope:
            </p>
            <ul className="list-disc pl-5 font-mono text-xs">
              <li>{r.appendix.files.cbom} (CycloneDX 1.6)</li>
              {r.appendix.files.csv.map((f) => (
                <li key={f}>{f} (M-23-02 columns)</li>
              ))}
            </ul>
          </Section>

          <Section id="appendix-c" title="Appendix C · Terms">
            <dl className="grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[12rem_minmax(0,1fr)]">
              {TERMS.map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="font-medium">{k}</dt>
                  <dd className="max-sm:mb-1">{v}</dd>
                </div>
              ))}
            </dl>
          </Section>

          <Marking marking={r.marking} />
        </div>
      </PrintFrame>
    </article>
  )
}

type Level = Exclude<ApiReadinessReport["posture"]["level"], "clear">

/** Guardian's own endpoints and certificates at one level. */
type Wide = { endpoints: number; certificates: number }

/** The three levels the figures and the rating sentence count, worst first. */
const LEVELS: Level[] = ["critical", "high", "medium"]

/**
 * Guardian's own endpoints and certificates at each level: what its
 * guardian-wide findings count beside the pairs. An endpoint a pair already
 * counts (`alsoIn`) is not counted twice.
 */
function guardianWide(r: ApiReadinessReport): Record<Level, Wide> {
  const out = Object.fromEntries(LEVELS.map((s) => [s, { endpoints: 0, certificates: 0 }])) as Record<Level, Wide>
  for (const f of r.findings) {
    if (!f.guardianWide || f.severity === "informational") continue
    out[f.severity].certificates += f.certificates
    out[f.severity].endpoints += f.count - f.pairs - f.certificates
  }
  return out
}

/** "11 pairs · 1 endpoint": what a level's figure is made of. */
const parts = (pairs: number, w: Wide) =>
  [plural(pairs, "pair"), w.certificates ? plural(w.certificates, "certificate") : "", w.endpoints ? plural(w.endpoints, "endpoint") : ""].filter(Boolean).join(" · ")

/** The rating in one sentence: what it means for the scope, and whose items it counts. */
function verdict(r: ApiReadinessReport, name: string, wide: Record<Level, Wide>) {
  const scope = r.scope.all ? "The deployment" : `Realm ${name}`
  const { open } = r.posture
  const many = (l: Level) => open[l] !== 1
  // What could not be assessed is said, and what is said of the rest is of the pairs assessed.
  const unread = r.summary.unassessed ? ` ${plural(r.summary.unassessed, "service pair")} could not be assessed.` : ""
  switch (r.posture.level) {
    case "critical":
      return `${scope} is not ready for post-quantum cryptography: ${open.critical} of its service pairs ${many("critical") ? "have" : "has"} weaknesses an attacker can exploit today, without a quantum computer.`
    case "high":
      return `${scope} is not ready for post-quantum cryptography: nothing ${unread ? "assessed " : ""}is weak today, but ${whose(r.summary.high, wide.high)} ${many("high") ? "use" : "uses"} a quantum-vulnerable key exchange, so traffic recorded now could be decrypted once a quantum computer exists.${unread}`
    case "medium":
      return `${scope} has no quantum-vulnerable key exchange${unread ? " among the pairs assessed" : ""}, but ${whose(r.summary.medium, wide.medium)} ${many("medium") ? "fall" : "falls"} short of the standard the policy requires or ${many("medium") ? "rely" : "relies"} on a quantum-vulnerable signature.${unread}`
    default:
      if (r.summary.unassessed) return `Nothing in scope is at risk, but ${plural(r.summary.unassessed, "service pair")} could not be assessed.`
      if (!r.posture.cryptographic) return "Nothing in scope is at risk: no service pair used a cryptographic protocol."
      return "Everything in scope is quantum-safe or carries no cryptography."
  }
}

/** "2 service pairs and 2 of guardian's own TLS endpoints": what a level counts, by whose it is. */
const whose = (pairs: number, w: Wide) =>
  listWords(
    [
      pairs ? plural(pairs, "service pair") : "",
      w.certificates ? `${plural(w.certificates, "certificate")} guardian issued` : "",
      w.endpoints ? `${w.endpoints} of guardian's own TLS endpoints` : "",
    ].filter(Boolean)
  )

/** The pairs alone, as the inventory counts them: the share, then each level, then what could not be rated, then what carries no cryptography. */
function pairWords(r: ApiReadinessReport, share: number) {
  const s = r.summary
  if (!r.posture.cryptographic) return "No service pair in scope used a cryptographic protocol."
  const levels = LEVELS.filter((l) => s[l] > 0).map((l, i) => {
    const n = s[l]
    return i === 0 ? `${n} ${n === 1 ? "is" : "are"} ${l}` : `${n} ${l}`
  })
  const unrated = s.unassessed ? `${s.unassessed} could not be assessed` : ""
  const rest = levels.length ? `${listWords(levels)}${unrated ? `, and ${unrated}` : ""}` : unrated
  const safe = `Of the ${plural(r.posture.cryptographic, "service pair")} that ${r.posture.cryptographic === 1 ? "uses" : "use"} a cryptographic protocol, ${r.posture.safe} (${share}%) ${r.posture.safe === 1 ? "is" : "are"} already quantum-safe.`
  const none = s.none ? `${plural(s.none, "pair")} ${s.none === 1 ? "carries" : "carry"} no cryptographic protocol.` : ""
  return [safe, rest && `${rest}.`, none].filter(Boolean).join(" ")
}

/** Guardian's own endpoints and certificates, apart from the pairs: "Guardian's own … add 1 high and 3 medium." */
function wideWords(wide: Record<Level, Wide>) {
  const levels = LEVELS.filter((l) => wide[l].endpoints + wide[l].certificates > 0).map((l) => `${wide[l].endpoints + wide[l].certificates} ${l}`)
  return levels.length ? `Guardian's own TLS endpoints and certificates add ${listWords(levels)}.` : ""
}

const POSTURE_TONE: Record<ApiReadinessReport["posture"]["level"], Tone> = {
  critical: SEVERITY_TONE.critical,
  high: SEVERITY_TONE.high,
  medium: SEVERITY_TONE.medium,
  clear: "ok",
}

/** The posture's tint, as a finding callout's: the level's soft colour behind words in the page's own. */
const POSTURE_TINT: Record<ApiReadinessReport["posture"]["level"], string> = {
  critical: "bg-destructive/10",
  high: "bg-destructive/6",
  medium: "bg-foreground/5",
  clear: "bg-sidebar-primary/10",
}


const EVIDENCE: Record<string, string> = {
  cbom: "the CBOM",
  "tls-probes": "the TLS probes",
  "certificate-inventory": "the certificate inventory",
  "monitoring-coverage": "the monitoring coverage",
}

const TERMS: [string, string][] = [
  ["Service pair", "One server and port, with the application that reached it."],
  ["ML-KEM", "FIPS 203 key encapsulation: the post-quantum key exchange."],
  ["ML-DSA", "FIPS 204 signatures: the post-quantum signature."],
  ["Harvest now, decrypt later", "Recording traffic today to decrypt once a quantum computer exists."],
  ["Observer", "conflux's reader of handshakes on a node; it keeps no payload."],
  ["Guardian-wide", "This guardian's own TLS endpoints and certificates, whatever the realm the report covers."],
]
