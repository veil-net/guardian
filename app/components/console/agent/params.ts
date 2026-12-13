import { ALL_REALMS } from "@/components/console/inventory/vocabulary"
import { CATEGORIES, SEVERITIES } from "@/components/console/agent/vocabulary"
import type { AgentTask, FindingCategory, FindingSeverity, FindingStatus } from "@/lib/guardian/api-types"

/** The tabs of the Agent page. */
export type AgentTab = "findings" | "runs" | "setup"

/** The Findings tab's status filter: open and acknowledged together by default. */
export type StatusFilter = "active" | FindingStatus | "all"

export const STATUS_FILTERS: { value: StatusFilter; label: string }[] = [
  { value: "active", label: "Open and acknowledged" },
  { value: "open", label: "Open" },
  { value: "acknowledged", label: "Acknowledged" },
  { value: "not-a-threat", label: "Not a threat" },
  { value: "resolved", label: "Resolved" },
  { value: "all", label: "Any status" },
]

/** What the status filter asks the API for. */
export const statusesOf = (f: StatusFilter): FindingStatus[] | undefined =>
  f === "all" ? undefined : f === "active" ? ["open", "acknowledged"] : [f]

/**
 * The page's choices, in the address so a link opens them: the tab (none
 * until the person picks one, which opens Setup until a check-in), the
 * filters, the realm (the scope's), the finding whose sheet is open, and the
 * task Setup turns on first (Discover's setup card asks for the plan's).
 */
export interface AgentParams {
  tab: AgentTab | ""
  status: StatusFilter
  severity: FindingSeverity | ""
  category: FindingCategory | ""
  realm: string
  finding: string
  task: AgentTask | ""
}

const TABS: AgentTab[] = ["findings", "runs", "setup"]
const TASKS: AgentTask[] = ["hunt", "quantum-safety"]

export const parseAgent = (sp: URLSearchParams, realm: string): AgentParams => ({
  tab: TABS.find((t) => t === sp.get("tab")) ?? "",
  status: STATUS_FILTERS.find((f) => f.value === sp.get("status"))?.value ?? "active",
  severity: SEVERITIES.find((s) => s === sp.get("severity")) ?? "",
  category: CATEGORIES.find((c) => c === sp.get("category")) ?? "",
  realm: realm === ALL_REALMS ? "" : realm,
  finding: sp.get("finding") ?? "",
  task: TASKS.find((t) => t === sp.get("task")) ?? "",
})

export const agentHref = (p: Partial<AgentParams>) => {
  const q = new URLSearchParams()
  if (p.tab) q.set("tab", p.tab)
  if (p.status && p.status !== "active") q.set("status", p.status)
  if (p.severity) q.set("severity", p.severity)
  if (p.category) q.set("category", p.category)
  if (p.realm) q.set("realm", p.realm)
  if (p.finding) q.set("finding", p.finding)
  if (p.task) q.set("task", p.task)
  const s = q.toString()
  return `/protect/agent${s ? `?${s}` : ""}`
}
