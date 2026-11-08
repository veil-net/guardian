"use client"

import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Meter, softBadge, StatusDot } from "@/components/console/primitives"
import type {
  ApiCertificate,
  ApiEndpoint,
  ApiPkiEvent,
  CertProfile,
  CertStatus,
  KeyAlgorithm,
  ProbeOutcome,
  RevocationReason,
} from "@/lib/guardian/api-types"
import { daysLeft, fdate, getNow, ms } from "@/lib/guardian/format"
import { toneText, type Tone } from "@/lib/guardian/tone"

/** The certificates page's words, once, so the table, the sheet and the dialogs say the same. */

export const PROFILE_LABEL: Record<CertProfile, string> = {
  server: "Servers",
  client: "Clients",
  "server+client": "Both",
}

export const PROFILE_KIND: Record<CertProfile, string> = {
  server: "Server certificate",
  client: "Client certificate",
  "server+client": "Server and client certificate",
}

export const STATUS_LABEL: Record<CertStatus, string> = {
  valid: "Valid",
  expiring: "Expiring",
  expired: "Expired",
  revoked: "Revoked",
}

export const STATUS_TONE: Record<CertStatus, Tone> = {
  valid: "ok",
  expiring: "warn",
  expired: "bad",
  revoked: "muted",
}

export const OUTCOME_LABEL: Record<ProbeOutcome, string> = {
  holds: "Holds",
  fails: "Fails",
  unreachable: "Unreachable",
}

export const OUTCOME_TONE: Record<ProbeOutcome, Tone> = {
  holds: "ok",
  fails: "bad",
  unreachable: "warn",
}

export const REASONS: { value: RevocationReason; label: string }[] = [
  { value: "superseded", label: "Superseded: replaced by a new certificate" },
  { value: "keyCompromise", label: "Key compromise" },
  { value: "affiliationChanged", label: "Affiliation changed" },
  { value: "cessationOfOperation", label: "Cessation of operation" },
  { value: "unspecified", label: "Unspecified" },
]

export const REASON_LABEL: Record<string, string> = {
  superseded: "superseded",
  keyCompromise: "key compromise",
  affiliationChanged: "affiliation changed",
  cessationOfOperation: "cessation of operation",
  unspecified: "unspecified",
  privilegeWithdrawn: "privilege withdrawn",
}

/** The keys a key made here can be, as the Issue dialog offers them. */
export const KEY_CHOICES: { value: KeyAlgorithm; label: string }[] = [
  { value: "ml-dsa-65", label: "ML-DSA-65 · quantum-safe" },
  { value: "ml-dsa-87", label: "ML-DSA-87 · quantum-safe, CNSA 2.0" },
  { value: "ml-dsa-44", label: "ML-DSA-44 · quantum-safe" },
  { value: "ecdsa-p384", label: "ECDSA P-384 · classical" },
  { value: "ecdsa-p256", label: "ECDSA P-256 · classical" },
]

/** And an authority's keys. */
export const CA_KEY_CHOICES: { value: KeyAlgorithm; label: string }[] = [
  { value: "ml-dsa-87", label: "ML-DSA-87 · quantum-safe, CNSA 2.0" },
  { value: "ml-dsa-65", label: "ML-DSA-65 · quantum-safe" },
  { value: "ml-dsa-44", label: "ML-DSA-44 · quantum-safe" },
  { value: "ecdsa-p384", label: "ECDSA P-384 · classical" },
]

export const isPqcKey = (algorithm: string) => algorithm.toUpperCase().startsWith("ML-DSA") || algorithm.startsWith("ml-dsa")

/** `pqc` in the accent's tint, `classical` outlined in the destructive colour: a word either way. */
export function ClassTag({ cls, className }: { cls: string | undefined | null; className?: string }) {
  if (!cls) return null
  const pqc = cls === "pqc" || cls === "hybrid"
  return (
    <Badge
      variant={pqc ? "secondary" : "outline"}
      className={cn("font-normal", pqc ? softBadge : "text-destructive", className)}
    >
      {cls}
    </Badge>
  )
}

/** A certificate's state, as a dot and its word. */
export function CertStatusMark({ c, className }: { c: Pick<ApiCertificate, "status">; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs font-medium", toneText[STATUS_TONE[c.status]], className)}>
      <StatusDot tone={STATUS_TONE[c.status]} />
      {STATUS_LABEL[c.status]}
    </span>
  )
}

/** How long a live certificate has left, short: "9 d", "expired", "revoked". */
export function certShort(c: Pick<ApiCertificate, "status" | "notAfter">) {
  if (c.status === "revoked") return "revoked"
  const d = daysLeft(c.notAfter)
  return d < 0 ? "expired" : `${d} d`
}

/**
 * Its time left as a credential's always reads: a meter of its life still to
 * run, and the days beside it, warning within 30.
 */
export function CertExpiry({ c, className }: { c: Pick<ApiCertificate, "status" | "notAfter" | "notBefore" | "commonName">; className?: string }) {
  const life = Math.max(1, ms(c.notAfter) - ms(c.notBefore))
  const left = Math.max(0, ms(c.notAfter) - getNow())
  const tone: Tone = STATUS_TONE[c.status] === "ok" ? "default" : STATUS_TONE[c.status]
  return (
    <span className={cn("flex min-w-0 items-center gap-2", className)}>
      <span className="min-w-10 flex-1">
        <Meter value={c.status === "revoked" ? 0 : (left / life) * 100} tone={tone} label={`${c.commonName} time left`} />
      </span>
      <span className={cn("w-13 shrink-0 text-right font-mono text-xs", toneText[tone])}>{certShort(c)}</span>
    </span>
  )
}

/** When it ends, as the table says it: the date, then how far off. */
export function expiryText(c: Pick<ApiCertificate, "status" | "notAfter" | "revokedAt" | "revocationReason">) {
  if (c.status === "revoked") {
    return `revoked ${fdate(c.revokedAt!)}${c.revocationReason ? `, ${REASON_LABEL[c.revocationReason] ?? c.revocationReason}` : ""}`
  }
  const d = daysLeft(c.notAfter)
  if (d < 0) return `expired ${fdate(c.notAfter)}`
  return d === 0 ? "today" : d === 1 ? "in a day" : `in ${d} days`
}

/** The line under an expiry date in the table: how far off, or why it ended. */
export function expiryNote(c: Pick<ApiCertificate, "status" | "notAfter" | "revocationReason">) {
  if (c.status === "revoked") return REASON_LABEL[c.revocationReason ?? ""] ?? c.revocationReason ?? "revoked"
  const d = daysLeft(c.notAfter)
  if (d < 0) return `${-d} day${d === -1 ? "" : "s"} ago`
  return d === 0 ? "today" : d === 1 ? "in a day" : `in ${d} days`
}

export const endpointName = (e: { host: string; port: number }) =>
  `${e.host.includes(":") ? `[${e.host}]` : e.host}:${e.port}`

/** What a probe's requirement came to, in a few words. */
export function requirementText(e: Pick<ApiEndpoint, "outcome" | "report">) {
  if (!e.outcome) return "Not probed yet"
  if (e.outcome === "holds") {
    return e.report?.chainValid && e.report.authentication === "pqc"
      ? "Holds: post-quantum key exchange and authentication"
      : "Holds: post-quantum key exchange"
  }
  return e.report?.problem ?? OUTCOME_LABEL[e.outcome]
}

/** One line of a certificate's record. */
export function eventText(e: ApiPkiEvent): string {
  const d = e.details as Record<string, string | number | undefined>
  const where = d.host ? endpointName({ host: String(d.host), port: Number(d.port) }) : ""
  const who = e.actor ?? "guardian"
  const failed = e.outcome === "failed" ? ` — failed: ${e.message ?? "conflux refused"}` : ""
  switch (e.action) {
    case "issued":
      return `${who} issued it ${d.keyOrigin === "generated" ? "with a key made here" : "from a signing request"}${failed}`
    case "renewed":
      return `${who} renewed it${failed}`
    case "revoked":
      return `${who} revoked it${d.reason ? `, ${REASON_LABEL[String(d.reason)] ?? d.reason}` : ""}${failed}`
    case "served":
      return `First served on ${where}${d.replacing ? `, replacing ${String(d.replacing)}` : ""}`
    case "probe-held":
      return `Probe held on ${where}`
    case "probe-failed":
      return `Probe failed on ${where}${d.problem ? `: ${String(d.problem)}` : ""}`
    case "probe-unreachable":
      return `${where} did not answer${d.problem ? `: ${String(d.problem)}` : ""}`
    case "endpoint-added":
      return `${who} began watching ${where}`
    case "endpoint-removed":
      return `${who} stopped watching ${where}`
    default:
      return `${e.action}${failed}`
  }
}

/** A name for a file the browser saves: what no file system minds. */
export const fileBase = (cn: string) =>
  cn
    .toLowerCase()
    .replace(/^\*\./, "wildcard.")
    .replace(/[^a-z0-9.-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "") || "certificate"

/** The common name of an RFC 4514 subject. */
export const cnOf = (subject: string) => /(?:^|,)CN=((?:[^,\\]|\\.)+)/.exec(subject)?.[1]?.replace(/\\(.)/g, "$1") ?? subject
