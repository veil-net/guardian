"use client"

import type { AttentionLevel } from "@/components/console/attention-list"
import { LevelBadge } from "@/components/console/level-badge"
import type { SubRealmOption } from "@/components/console/sub-realm-multi-select"
import type { NodeView, useConsole } from "@/hooks/use-console"
import type {
  AgentTask,
  ApiAgentTask,
  ApiFindingEvent,
  ApiSuggestedAction,
  FindingCategory,
  FindingConfidence,
  FindingSeverity,
  FindingStatus,
} from "@/lib/guardian/api-types"
import { cadenceOf, TASK_WORD } from "@/lib/guardian/agent-clients"
import { AGENT_BLOCK_SCOPE, agentNeeds } from "@/lib/guardian/agent-link"
import { ago, ftime, listWords, plural } from "@/lib/guardian/format"
import { SERVICE_ACCOUNT_RESOURCE_CATALOGUE } from "@/lib/guardian/types"
import { riskTone, type Tone } from "@/lib/guardian/tone"

type Console = ReturnType<typeof useConsole>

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

/** The console's severity scale, as the PQC risk tiers say it: Critical destructive, High softened, Medium the page's colour, the rest muted. */
export const SEVERITY_TONE: Record<FindingSeverity, Tone> = {
  critical: riskTone.critical,
  high: riskTone.high,
  medium: riskTone.medium,
  low: riskTone.unassessed,
  info: riskTone.unassessed,
}

/** A finding's level on an attention list: info sits with low. */
export const FINDING_LEVEL: Record<FindingSeverity, AttentionLevel> = {
  critical: "critical",
  high: "high",
  medium: "medium",
  low: "low",
  info: "low",
}

/** How many in all, over every severity. */
export const severityTotal = (counts: Record<FindingSeverity, number>) => SEVERITIES.reduce((n, s) => n + counts[s], 0)

export function SeverityBadge({ severity }: { severity: FindingSeverity }) {
  return <LevelBadge tone={SEVERITY_TONE[severity]}>{SEVERITY_WORD[severity]}</LevelBadge>
}

/** A node's worst open or acknowledged finding, as the network map and Nodes needing attention say it. */
export interface FindingMark {
  severity: FindingSeverity
  title: string
  status: FindingStatus
  /** Its sheet on the Agent page. */
  href: string
}

/** "Open finding: Port scan …", or "Acknowledged finding: …" once a person has it. */
export const findingLine = (m: FindingMark) =>
  `${m.status === "acknowledged" ? "Acknowledged" : "Open"} finding: ${m.title}`

/** "High · Port scan from …", or null for a node with no open finding. */
export const findingWords = (m: FindingMark | undefined) => (m ? `${SEVERITY_WORD[m.severity]} · ${m.title}` : null)

/** What a node's tag on the map says of its finding: "critical finding". */
export const findingTag = (m: FindingMark) => `${SEVERITY_WORD[m.severity].toLowerCase()} finding`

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

/** Not a threat and Resolved: settled, so the only decision left is to open it again. */
export const isSettled = (s: FindingStatus) => s === "not-a-threat" || s === "resolved"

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

/**
 * A line of a finding's timeline, from what the API recorded: "Reported it,
 * High, with 24 records." Evidence is the records and the saved queries it
 * cited, whichever there are; a severity a repeat report raised is said.
 */
export function eventWords(e: ApiFindingEvent): string {
  const d = e.details
  const note = typeof d.note === "string" && d.note ? ` ${d.note}` : ""
  const count = (v: unknown, one: string, many?: string) =>
    typeof v === "number" && v > 0 ? plural(v, one, many) : null
  const cited = [count(d.records, "record"), count(d.queries, "saved query", "saved queries")].filter(Boolean)
  const evidence = cited.length ? cited.join(" and ") : null
  const level = (v: unknown) =>
    typeof v === "string" && v in SEVERITY_WORD ? SEVERITY_WORD[v as FindingSeverity] : String(v)
  const status = (v: unknown) =>
    typeof v === "string" && v in STATUS_WORD ? STATUS_WORD[v as FindingStatus] : String(v)
  // A change of severity is logged `{ from, to }`; a report's own is the level alone.
  const sev = typeof d.severity === "object" && d.severity ? (d.severity as { from?: unknown; to?: unknown }) : null
  const raised = sev?.to && sev.from !== sev.to ? ` and raised it from ${level(sev.from)} to ${level(sev.to)}` : ""
  switch (e.action) {
    case "reported":
      return `Reported it${d.severity && !sev ? `, ${level(d.severity)}` : ""}${evidence ? `, with ${evidence}` : ""}.${note}`
    case "added":
      return `Added ${evidence ?? "evidence"}${raised}.${note}`
    case "seen-again":
      return `Saw it again${evidence ? ` in ${evidence}` : ""}.${note}`
    case "reopened":
      return `Opened it again${evidence ? ` with ${evidence}` : ""}${raised}.${note}`
    case "updated": {
      const changed = sev?.to
        ? `Changed it from ${level(sev.from)} to ${level(sev.to)}.`
        : evidence
          ? ""
          : "Updated it."
      return [changed, evidence ? `Added ${evidence}.` : ""].filter(Boolean).join(" ") + note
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

/** What each task does, as Setup and the turn-on dialog say it. */
export const TASK_LINE: Record<AgentTask, string> = {
  hunt: "Reads flow records and writes findings to Protect.",
  "quantum-safety": "Reads the inventory and writes its analysis to Discover's plan and report.",
}

/** Whether the agent may block a node: only when a person asks it to, since a suggested step never runs by itself. */
export const BLOCK_TITLE = "Let it block nodes"
export const blockLine = (on: boolean) =>
  on ? "On: it may block a node when you ask it to." : "Off: it only suggests a block, and a person presses the button."

/**
 * Whether this person's role lets their agent do a task, or block nodes:
 * hunting is every manager's, the rest an admin's. Not what a set of scopes
 * allows (`mayDo` in agent-link.ts): what the role may turn on.
 */
export const roleMayTurnOn = (isAdmin: boolean, what: AgentTask | "block") => what === "hunt" || isAdmin

/**
 * The realms this person may give their agent, to choose from: a manager of
 * some realms the ones they operate, anyone else every active sub-realm.
 */
export const agentRealmOptions = (g: Console): SubRealmOption[] =>
  g.scopedManager
    ? g.memberships
        .filter((m) => m.access === "operator")
        .map((m) => ({ id: m.realmId, name: m.realmName, cidr: g.realmById(m.realmId)?.cidr ?? "" }))
    : g.realms
        .filter((r) => r.depth > 0 && r.status !== "archived")
        .map((r) => ({ id: r.id, name: r.name, cidr: r.cidr }))

/** Why a manager of some realms has none to give: the realms are theirs to operate, an admin's to grant. */
export const NO_OPERATED_REALM = "You operate no realm, so it would see none. An admin can make you an operator of one."
/** Why there is no sub-realm to choose: every realm is still there to give. */
export const NO_SUB_REALM = "No active sub-realm yet: choose All realms."

/** Why a manager's agent may not do what only an admin's does. */
export const ADMIN_ONLY = {
  "quantum-safety": "Publishing Discover's plan and report is an admin's.",
  block: "Blocking nodes is an admin's.",
} as const

/** A time on the Runs tab and its tiles: the hour alone, "06:02". */
export const hm = (iso: string) => ftime(iso).slice(-5)

/** A span of time as its ends: "05:00 to 06:00" within a day (UTC), "12 Dec 06:00 to 13 Dec 06:00" across days. */
export const spanWords = (from: string, to: string) =>
  from.slice(0, 10) === to.slice(0, 10) ? `${hm(from)} to ${hm(to)}` : `${ftime(from)} to ${ftime(to)}`

/** A suggested step that acts on a node, and the console's dialog that takes it. */
export type NodeStepKind = "block_node" | "unblock_node" | "revoke_node"

export const isNodeStep = (k: ApiSuggestedAction["kind"]): k is NodeStepKind =>
  k === "block_node" || k === "unblock_node" || k === "revoke_node"

/**
 * May this person take this suggested step on its node, here, now: blocking
 * and unblocking are an admin's while console control is on, revoking is an
 * operator's of the finding's realm. `taken` where the fleet already shows it
 * done (a block on a node blocked already); `reason` where it may not be
 * taken; null for a step that is not a node's, or names no node in view.
 */
export function nodeStep(g: Console, a: ApiSuggestedAction, realmId: string) {
  if (!isNodeStep(a.kind) || !a.nodeId) return null
  const node = g.nodeById(a.nodeId)
  if (!node) return null
  const n: NodeView = g.nodeView(node)
  const taken =
    a.kind === "block_node"
      ? n.block
        ? "Already blocked."
        : n.revoked
          ? "Revoked."
          : null
      : a.kind === "unblock_node"
        ? n.block
          ? null
          : "Not blocked."
        : n.revoked
          ? "Already revoked."
          : null
  const reason =
    a.kind === "revoke_node"
      ? g.canOperateRealm(realmId)
        ? null
        : "Revoking a node is for an operator of its realm."
      : !g.can.realm
        ? "Blocking a node is an admin's."
        : g.cliControl
          ? "Console control is off: blocks are set from conflux."
          : null
  return {
    kind: a.kind,
    node: n,
    taken,
    reason,
    open: () =>
      g.openModal(
        a.kind === "revoke_node"
          ? { kind: "revoke", nodeId: n.id }
          : { kind: a.kind === "block_node" ? "block" : "unblock", nodeId: n.id }
      ),
  }
}

/** Deciding a finding, and ticking its steps done, is for an operator of its realm (an admin, or a manager there). */
export const DECIDER = "Deciding a finding is for an operator of its realm."

/** A catalogue label as a sentence takes it: "Flow records" reads "flow records", "PQC inventory" stays. */
const inSentence = (label: string) => (/^[A-Z][a-z]/.test(label) ? label[0].toLowerCase() + label.slice(1) : label)

/**
 * What its owner or an admin took off a person's agent, as its owner's Setup
 * says it: what it no longer does, which of its tasks (and its blocking) that
 * stops, that turning a task on will not give it back, and, where a stopped
 * task needs one its owner may give back, where they do. Null with nothing
 * taken off.
 */
export function withheldWords(
  withheld: readonly string[],
  on: readonly AgentTask[],
  block: boolean,
  mayHold: readonly string[]
): string | null {
  const doing: string[] = []
  for (const r of SERVICE_ACCOUNT_RESOURCE_CATALOGUE) {
    if (withheld.includes(`${r.id}:read`)) doing.push(`reads ${inSentence(r.label)}`)
    if (withheld.includes(`${r.id}:write`)) doing.push(`writes ${inSentence(r.label)}`)
  }
  if (doing.length === 0) return null
  const stops = (needs: readonly string[]) => needs.some((s) => withheld.includes(s))
  const stopped = [
    ...on.filter((t) => stops(agentNeeds([t], false))).map((t) => inSentence(TASK_WORD[t])),
    ...(block && stops([AGENT_BLOCK_SCOPE]) ? ["blocking nodes"] : []),
  ]
  const back = withheld.some((s) => mayHold.includes(s)) ? ": change its privileges under Manage account." : "."
  return stopped.length > 0
    ? `Your agent no longer ${listWords(doing)}, so ${listWords(stopped)} can't run. Turning a task on won't give that back${back}`
    : `Your agent no longer ${listWords(doing)}. Turning a task on won't give that back.`
}
