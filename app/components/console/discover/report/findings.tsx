"use client"

import type * as React from "react"

import { Badge } from "@/components/ui/badge"
import { ChangeTitle } from "@/components/console/discover/change-title"
import { stepsFirst, stepWords } from "@/components/console/discover/report/steps"
import { appProtocolLabel, keyExchangeLabel, protocolFamily } from "@/components/console/inventory/vocabulary"
import type { ApiReadinessReport, ApiReportFinding, ApiReportStep, ReportDue, ReportSeverity } from "@/lib/guardian/api-types"
import { fdate } from "@/lib/guardian/format"
import { riskTone, toneBadge, type Tone } from "@/lib/guardian/tone"
import { cn } from "cn"

/**
 * The report's findings, as the API numbered and worded them: the summary
 * table (a list on a phone), then each one in full. Nothing is rated here.
 */

export const SEVERITY_WORD: Record<ReportSeverity, string> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  informational: "Informational",
}

/** An example's key exchange as the report names it: a classical one with no group recorded is quantum-vulnerable, NIST's word. */
const exampleKex = (e: Parameters<typeof keyExchangeLabel>[0]) => (!e.group && e.keyExchange === "classical" ? "quantum-vulnerable" : keyExchangeLabel(e))

/** A severity's tone, a risk tier's: informational is the unassessed tier, a key exchange not seen. */
export const SEVERITY_TONE: Record<ReportSeverity, Tone> = {
  critical: riskTone.critical,
  high: riskTone.high,
  medium: riskTone.medium,
  informational: riskTone.unassessed,
}

/** A finding's level as its soft badge. */
export function SeverityBadge({ severity }: { severity: ReportSeverity }) {
  return (
    <Badge variant="outline" className={toneBadge[SEVERITY_TONE[severity]]}>
      {SEVERITY_WORD[severity]}
    </Badge>
  )
}

/** When it is due: "Now", "By 31 Dec 2030", or a dash. */
export const dueWords = (due: ReportDue) => (due === "now" ? "Now" : due ? `By ${due.text}` : "—")

const WHO: Record<string, string> = { server: "server", client: "client", replace: "replace", unclear: "undetermined", issuer: "issuer" }

/** Who must change, with how many each: "Server 5 · client 4", "Issuer". */
export function whoWords(who: ApiReportFinding["who"]) {
  const parts = Object.entries(who).filter(([, n]) => n)
  if (!parts.length) return "—"
  const words = parts.map(([k, n]) => (parts.length === 1 ? WHO[k] : `${WHO[k]} ${n}`)).join(" · ")
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** A step as the roadmap says it: what changes, and where, as the Plan says it. */
export function StepAction({ step }: { step: ApiReportStep }) {
  const { kind } = step
  if (kind === "reissue") return <>Re-issue {step.subject} on ML-DSA keys</>
  return <ChangeTitle c={{ ...step, kind }} />
}

/**
 * A table too wide for a phone, scrolling in its own box: focusable, so the
 * keyboard scrolls it too.
 */
export function ScrollBox({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <div tabIndex={0} className={cn("overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-ring/50", className)}>
      {children}
    </div>
  )
}

/** A report table's cell, and its column head. */
export const cell = "border px-2 py-1.5 align-top"
export const head = cn(cell, "bg-muted text-left text-xs font-medium")

/** Step ids kept whole on a line: a narrow column wraps between them, never at an id's hyphen. */
function Unbroken({ text }: { text: string }) {
  return text.split(/(S-\d+)/).map((part, i) =>
    i % 2 ? (
      <span key={i} className="whitespace-nowrap">
        {part}
      </span>
    ) : (
      part
    )
  )
}

/** Section 3: every finding in a row, worst first. */
export function FindingsSummary({ report }: { report: ApiReadinessReport }) {
  if (!report.findings.length)
    return <p className="text-sm">No findings: every pair observed, endpoint probed and certificate issued is quantum-safe or carries no cryptography.</p>
  return (
    <>
      <ScrollBox className="max-md:hidden print:block!">
        <table className="w-full border-collapse text-sm" aria-label="Findings">
          <thead>
            <tr>
              <th scope="col" className={head}>ID</th>
              <th scope="col" className={head}>Finding</th>
              <th scope="col" className={head}>Severity</th>
              <th scope="col" className={cn(head, "text-right")}>Count</th>
              <th scope="col" className={head}>Change needed on</th>
              <th scope="col" className={head}>Steps</th>
            </tr>
          </thead>
          <tbody>
            {report.findings.map((f) => (
              <tr key={f.id} className="break-inside-avoid">
                <td className={cn(cell, "font-mono whitespace-nowrap")}>
                  <a href={`#${f.id}`} className="underline-offset-4 hover:underline">
                    {f.id}
                  </a>
                </td>
                <td className={cell}>
                  {f.title}
                  {f.guardianWide && <span className="text-foreground/60"> · guardian-wide</span>}
                </td>
                <td className={cell}>
                  <SeverityBadge severity={f.severity} />
                </td>
                <td className={cn(cell, "text-right font-mono tabular-nums")}>{f.count}</td>
                <td className={cell}>{whoWords(f.who)}</td>
                <td className={cn(cell, "font-mono")}>{f.steps.length ? <Unbroken text={stepWords(f.steps)} /> : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollBox>
      <ul aria-label="Findings" className="flex flex-col border md:hidden print:hidden">
        {report.findings.map((f) => (
          <li key={f.id} className="flex flex-col gap-1 border-b p-3 last:border-b-0">
            <div className="flex items-center justify-between gap-2">
              <a href={`#${f.id}`} className="font-mono text-sm">
                {f.id}
              </a>
              <SeverityBadge severity={f.severity} />
            </div>
            <span className="text-sm">{f.title}</span>
            <span className="text-xs text-foreground/60">
              {f.count} · {whoWords(f.who)} · {f.steps.length ? <Unbroken text={stepWords(f.steps)} /> : "no step"}
              {f.guardianWide ? " · guardian-wide" : ""}
            </span>
          </li>
        ))}
      </ul>
    </>
  )
}

/** What a finding found, in a few words: its pairs, endpoints and certificates, and who saw them. */
function affected(f: ApiReportFinding) {
  const parts = [
    f.pairs ? `${f.pairs} service ${f.pairs === 1 ? "pair" : "pairs"}, seen by ${f.nodes} ${f.nodes === 1 ? "node" : "nodes"} in ${f.realms.join(", ")}` : "",
    f.endpoints ? `${f.endpoints} probed ${f.endpoints === 1 ? "endpoint" : "endpoints"}` : "",
    f.certificates ? `${f.certificates} issued ${f.certificates === 1 ? "certificate" : "certificates"}` : "",
  ].filter(Boolean)
  return `${parts.join("; ")}${f.guardianWide ? " (guardian-wide, whatever the realm)" : ""}.`
}

/** Section 4: each finding in full, as the API worded it, with its evidence. */
export function FindingDetails({ report }: { report: ApiReadinessReport }) {
  return (
    <div className="flex flex-col gap-4">
      {report.findings.map((f) => (
        <section key={f.id} id={f.id} aria-labelledby={`${f.id}-title`} className="scroll-mt-32 border border-foreground/40 print:break-inside-avoid">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-foreground/40 bg-muted px-3 py-2">
            <h3 id={`${f.id}-title`} className="text-sm font-semibold">
              <span className="font-mono">{f.id}</span> · {f.title}
            </h3>
            <SeverityBadge severity={f.severity} />
          </div>
          <dl className="grid text-sm sm:grid-cols-[10rem_minmax(0,1fr)]">
            {[
              ["Affected", affected(f)],
              ["Description", f.description],
              ["Risk", f.significance],
              ["Recommendation", `${stepsFirst(f.steps)}${f.remediation}`],
              ["Change needed on", whoWords(f.who) === "—" ? f.owner : whoWords(f.who)],
              ["Fix by", dueWords(f.due) === "—" ? "Nothing to change yet" : `${dueWords(f.due)}${f.due && f.due !== "now" ? ` (${f.due.source}: ${f.due.label})` : ""}`],
              ["How to verify", f.fixCheck],
              ...(f.seeAlso.length ? [["See also", `${f.seeAlso.join(", ")}, which counts the servers the flows found too`]] : []),
            ].map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="border-b px-3 py-1.5 font-medium max-sm:pb-0 sm:border-b">{k}</dt>
                <dd className="border-b px-3 py-1.5">{v}</dd>
              </div>
            ))}
          </dl>
          {f.examples.length > 0 && (
            <ScrollBox>
              <table className="w-full border-collapse text-xs">
                <caption className="px-3 pt-2 pb-1 text-left text-xs font-semibold">Evidence: example pairs</caption>
                <thead>
                  <tr className="text-left">
                    <th scope="col" className="border-t px-3 py-1 font-medium">Service</th>
                    <th scope="col" className="border-t px-2 py-1 font-medium">Seen by</th>
                    <th scope="col" className="border-t px-2 py-1 font-medium">Negotiated</th>
                    <th scope="col" className="border-t px-2 py-1 font-medium">Assessment</th>
                  </tr>
                </thead>
                <tbody>
                  {f.examples.map((e) => (
                    <tr key={`${e.realm}|${e.service}|${e.application}`} className="align-top">
                      <td className="border-t px-3 py-1 font-mono wrap-anywhere">
                        {e.service}
                        {e.application ? ` · ${e.application}` : ""}
                        {e.appProtocol ? ` · ${appProtocolLabel(e)}` : ""}
                      </td>
                      <td className="border-t px-2 py-1">{e.seenBy.length > 2 ? `${e.seenBy.length} nodes` : e.seenBy.join(", ")}</td>
                      <td className="border-t px-2 py-1 font-mono wrap-anywhere">
                        {[e.tlsVersion ?? (e.protocol && protocolFamily({ protocol: e.protocol, transport: "" })), exampleKex(e)].filter(Boolean).join(" · ")}
                      </td>
                      <td className="border-t px-2 py-1">{e.why}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollBox>
          )}
          {(f.affected.endpoints.length > 0 || f.affected.certificates.length > 0) && (
            <ul className="flex flex-col gap-1 border-t px-3 py-2 text-xs" aria-label={`${f.id} endpoints and certificates`}>
              {f.affected.endpoints.map((e) => (
                <li key={`${e.host}:${e.port}`}>
                  <span className="font-mono">
                    {e.host}:{e.port}
                  </span>{" "}
                  · {[e.version, e.group, e.signature].filter(Boolean).join(" · ")}
                  {e.probedAt ? ` · probed ${fdate(e.probedAt)}` : ""}
                  {e.alsoIn ? ` · counted at ${e.alsoIn}` : ""}
                </li>
              ))}
              {f.affected.certificates.map((c) => (
                <li key={c.serial}>
                  <span className="font-mono">{c.commonName}</span> · {c.keyAlgorithm} · {c.issuer} · until {fdate(c.notAfter)}
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  )
}
