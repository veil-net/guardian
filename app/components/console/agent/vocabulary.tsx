"use client"

import { Badge } from "@/components/ui/badge"
import type {
  ApiAgentTask,
  ApiFindingEvent,
  ApiSuggestedAction,
  FindingCategory,
  FindingConfidence,
  FindingSeverity,
  FindingStatus,
} from "@/lib/guardian/api-types"
import { cadenceOf } from "@/lib/guardian/agent-clients"
import { ago, plural } from "@/lib/guardian/format"
import { toneBadge, type Tone } from "@/lib/guardian/tone"

/**
 * How the Agent page, its finding sheet and Protect's overview say a finding:
 * its severity, category, confidence and status in words and tones, and how a
 * task's check-ins stand.
 */

export const SEVERITIES: FindingSeverity[] = ["critical", "high", "medium", "low", "info"]

export const SEVERITY_WORD: Record<FindingSeverity, string> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
  info: "Info",
}

/** The console's severity scale: Critical destructive, High softened, Medium the page's colour, the rest muted. */
export const SEVERITY_TONE: Record<FindingSeverity, Tone> = {
  critical: "bad",
  high: "warn",
  medium: "default",
  low: "muted",
  info: "muted",
}

export function SeverityBadge({ severity }: { severity: FindingSeverity }) {
  return (
    <Badge variant="outline" className={toneBadge[SEVERITY_TONE[severity]]}>
      {SEVERITY_WORD[severity]}
    </Badge>
  )
}

/** A node's worst open finding, as the network map marks it. */
export interface FindingMark {
  severity: FindingSeverity
  title: string
}

/** "High · Port scan from …", or null for a node with no open finding. */
export const findingWords = (m: FindingMark | undefined) => (m ? `${SEVERITY_WORD[m.severity]} · ${m.title}` : null)

export const CATEGORIES: FindingCategory[] = [
  "scanning",
  "lateral-movement",
  "command-and-control",
  "exfiltration",
  "credential-access",
  "unusual-cryptography",
  "policy",
  "other",
]

export const CATEGORY_WORD: Record<FindingCategory, string> = {
  scanning: "Scanning",
  "lateral-movement": "Lateral movement",
  "command-and-control": "Command and control",
  exfiltration: "Exfiltration",
  "credential-access": "Credential access",
  "unusual-cryptography": "Unusual cryptography",
  policy: "Policy",
  other: "Other",
}

export const CONFIDENCE_WORD: Record<FindingConfidence, string> = { low: "Low", medium: "Medium", high: "High" }

export const STATUS_WORD: Record<FindingStatus, string> = {
  open: "Open",
  acknowledged: "Acknowledged",
  "not-a-threat": "Not a threat",
  resolved: "Resolved",
}

/** Open wants a person; acknowledged has one; the two ends are settled. */
export const STATUS_TONE: Record<FindingStatus, Tone> = {
  open: "warn",
  acknowledged: "default",
  "not-a-threat": "muted",
  resolved: "ok",
}

/** What a suggested action asks, as its button or its line says it. */
export const ACTION_WORD: Record<ApiSuggestedAction["kind"], string> = {
  block_node: "Block",
  unblock_node: "Unblock",
  revoke_node: "Revoke",
  inspect_host: "Inspect the host",
  rotate_credentials: "Rotate credentials",
  contact_owner: "Contact the owner",
  other: "Other",
}

/** A line of a finding's timeline, from what the API recorded: "Reported it, High, with 24 records." */
export function eventWords(e: ApiFindingEvent): string {
  const d = e.details
  const note = typeof d.note === "string" && d.note ? ` ${d.note}` : ""
  const records = typeof d.records === "number" ? plural(d.records, "record") : null
  const level = (v: unknown) =>
    typeof v === "string" && v in SEVERITY_WORD ? SEVERITY_WORD[v as FindingSeverity] : String(v)
  const status = (v: unknown) =>
    typeof v === "string" && v in STATUS_WORD ? STATUS_WORD[v as FindingStatus] : String(v)
  switch (e.action) {
    case "reported":
      return `Reported it${d.severity ? `, ${level(d.severity)}` : ""}${records ? `, with ${records}` : ""}.${note}`
    case "added":
      return `Added ${records ?? "records"}.${note}`
    case "seen-again":
      return `Saw it again${records ? ` in ${records}` : ""}.${note}`
    case "reopened":
      return `Opened it again.${note}`
    case "updated": {
      const sev = d.severity as { from?: unknown; to?: unknown } | undefined
      return `${sev?.to ? `Changed it from ${level(sev.from)} to ${level(sev.to)}.` : "Updated it."}${note}`
    }
    case "status": {
      const to = d.to ?? d.status
      return `Marked it ${status(to)}.${note}`
    }
    case "action-done":
      return `Marked a suggested step done${typeof d.kind === "string" && d.kind in ACTION_WORD ? `: ${ACTION_WORD[d.kind as ApiSuggestedAction["kind"]].toLowerCase()}` : ""}.${note}`
  }
}

/** A cadence as the overdue line says it: "hourly", "every 6 hours". */
export const cadenceWords = (minutes: number) =>
  minutes === 60
    ? "hourly"
    : minutes === 1440
      ? "daily"
      : minutes === 10080
        ? "weekly"
        : cadenceOf(minutes).label.toLowerCase()

/** How a task's check-ins stand, as the page's header says it. */
export function checkInState(task: ApiAgentTask): { tone: Tone; word: string } {
  if (task.state === "overdue") return { tone: "warn", word: `Overdue: expected ${cadenceWords(task.cadenceMinutes)}` }
  if (task.state === "never" || !task.lastCheckIn) return { tone: "muted", word: "Not checked in yet" }
  return { tone: "ok", word: `Checked in ${ago(task.lastCheckIn.at)}` }
}

/**
 * The page's one check-in state across the tasks that are on: overdue if any
 * is, else the latest check-in; none when nothing is on.
 */
export function agentCheckIn(tasks: ApiAgentTask[] | undefined) {
  const on = (tasks ?? []).filter((t) => t.enabled)
  if (!on.length) return null
  const overdue = on.find((t) => t.state === "overdue")
  if (overdue) return checkInState(overdue)
  const latest = on
    .filter((t) => t.lastCheckIn)
    .sort((a, b) => (b.lastCheckIn?.at ?? "").localeCompare(a.lastCheckIn?.at ?? ""))[0]
  return checkInState(latest ?? on[0])
}

/** Whether any task has checked in: until then the page opens on Setup. */
export const hasCheckedIn = (tasks: ApiAgentTask[] | undefined) => (tasks ?? []).some((t) => t.lastCheckIn)
