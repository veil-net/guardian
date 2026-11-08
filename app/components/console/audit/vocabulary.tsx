"use client"

/**
 * How every Audit page says things: a test's status, a requirement's, a
 * pack's, a request's and a decision's, each as its dot and its word; the
 * frameworks by their short names; how far an evidence item reaches; a period;
 * and the links between the pages, with their choices in the address. One
 * place, so the overview, the pages and the workspace agree.
 *
 * Guardian is the tool, not the auditor: nothing here says a requirement is
 * met. A requirement "passing" is passing guardian's tests of its own records.
 */
import { cn } from "cn"

import { StatusDot } from "@/components/console/primitives"
import type {
  ApiAuditRequest,
  ApiAuditTest,
  ApiCatalogue,
  ApiCatalogueControl,
  ApiEvidenceItem,
  ApiPack,
  ApiReviewItem,
} from "@/lib/guardian/api-types"
import { fdate } from "@/lib/guardian/format"
import { toneText, type Tone } from "@/lib/guardian/tone"

export interface Said {
  tone: Tone
  word: string
}

/** A status as it always reads: the dot and the word beside it. */
export function Mark({ said, className }: { said: Said; className?: string }) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
      <StatusDot tone={said.tone} className="size-2" />
      <span className={cn("truncate", said.tone === "bad" && toneText.bad)}>{said.word}</span>
    </span>
  )
}

/** A test as it last ran: failing is a control not holding; needing attention, something for a person to look at. */
export function testSaid(status: ApiAuditTest["status"]): Said {
  if (status === "failing") return { tone: "bad", word: "Failing" }
  if (status === "attention") return { tone: "warn", word: "Needs attention" }
  if (status === "passing") return { tone: "ok", word: "Passing" }
  return { tone: "muted", word: "Not run yet" }
}

/** Worst first: failing, needing attention, passing, not run. */
export const TEST_ORDER: Record<string, number> = { failing: 0, attention: 1, passing: 2, none: 3 }
export const testOrder = (t: Pick<ApiAuditTest, "status">) => TEST_ORDER[t.status ?? "none"]

/** A requirement's status, from its tests' latest run: the worst of them, or untested when it has none. */
export const CONTROL_SAID: Record<ApiCatalogueControl["status"], Said> = {
  failing: { tone: "bad", word: "Failing" },
  attention: { tone: "warn", word: "Needs attention" },
  passing: { tone: "ok", word: "Passing" },
  untested: { tone: "muted", word: "Untested" },
}

/** Whether guardian's records cover a requirement, or part of it with the rest the deployer's. */
export const COVERAGE_WORD: Record<ApiCatalogueControl["coverage"], string> = { evidence: "Covered", partial: "Partial" }

/** Where a test's finding is dealt with, and the product's page. */
export const AREA_WORD: Record<ApiAuditTest["area"], string> = { discover: "Discover", protect: "Protect", manage: "Manage" }
export const AREA_HREF: Record<ApiAuditTest["area"], string> = { discover: "/discover", protect: "/protect", manage: "/manage" }

/** The frameworks guardian maps, in the catalogue's order. */
export const FRAMEWORK_IDS = ["soc2", "iso27001", "cps234", "cps230", "ism", "nist-800-53"] as const

/** A framework by its short name: the switcher's, a chip's, a pack's. */
const FRAMEWORK_SHORT: Record<string, string> = {
  soc2: "SOC 2",
  iso27001: "ISO 27001",
  cps234: "CPS 234",
  cps230: "CPS 230",
  ism: "ASD ISM",
  "nist-800-53": "NIST 800-53",
}

export const frameworkWord = (id: string) => FRAMEWORK_SHORT[id] ?? id
export const frameworksWords = (ids: string[]) => (ids.length ? ids.map(frameworkWord).join(", ") : "Every framework")

/** How far an item reaches, as its manifest says it (`asOf`). */
export type Reach = "period" | "build" | "inventory-window" | "latest-probe"

export const REACH_WORD: Record<Reach, string> = {
  period: "Every record in the period",
  build: "As at the download",
  "inventory-window": "The last 90 days observed",
  "latest-probe": "Each endpoint's latest probe",
}

/**
 * Each item's reach, as the API's evidence registry makes it and docs/audit.md
 * lists it: the API's list of items says an item's kind, and its manifest the
 * reach. A log reaches the period, and everything else is as at the moment it
 * is made, but for these: the CBOM, the probes, and the access review, the
 * latest one closed in the period.
 */
const ITEM_REACH: Record<string, Reach> = { cbom: "inventory-window", "tls-probes": "latest-probe", "access-review": "period" }

export const reachOf = (item: Pick<ApiEvidenceItem, "id" | "kind">): Reach =>
  ITEM_REACH[item.id] ?? (item.kind === "log" ? "period" : "build")

export const KIND_WORD: Record<ApiEvidenceItem["kind"], string> = { snapshot: "Snapshot", log: "Log", document: "Document" }

export const PACK_SAID: Record<ApiPack["status"], Said> = {
  building: { tone: "muted", word: "Building" },
  complete: { tone: "ok", word: "Complete" },
  aborted: { tone: "bad", word: "Aborted" },
}

export const REQUEST_SAID: Record<ApiAuditRequest["status"], Said> = {
  open: { tone: "warn", word: "Open" },
  answered: { tone: "default", word: "Answered" },
  accepted: { tone: "ok", word: "Accepted" },
  rejected: { tone: "bad", word: "Rejected" },
}

export type Decision = NonNullable<ApiReviewItem["decision"]>
export const DECISIONS: Decision[] = ["keep", "change", "remove"]
export const DECISION_WORD: Record<Decision, string> = { keep: "Keep", change: "Change", remove: "Remove" }
export const DECISION_WHAT: Record<Decision, string> = {
  keep: "Their access stays as it is.",
  change: "Their role or setup should change, in People.",
  remove: "Their account should go, in People.",
}

export const GAP_SAID: Record<ApiCatalogue["gaps"][number]["status"], Said> = {
  open: { tone: "warn", word: "Open" },
  accepted: { tone: "muted", word: "Accepted" },
  "by design": { tone: "muted", word: "By design" },
  closed: { tone: "ok", word: "Closed" },
}

// --- periods -------------------------------------------------------------

/** A date input's day as the API's instant: its start, UTC. */
export const dayStart = (day: string) => (day ? `${day}T00:00:00Z` : undefined)

/** The day after a date input's: a period's `to` is exclusive, the picker's last day is not. */
export const dayAfter = (day: string) => {
  if (!day) return undefined
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  return d.toISOString().replace(".000Z", "Z")
}

/** An instant as a date input's day. */
export const dayOf = (iso: string) => iso.slice(0, 10)

/** An exclusive end as the last day it covers. */
export const lastDayOf = (iso: string) => {
  const d = new Date(iso)
  if (d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0) d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}

/** "1 Jul 2025 to 30 Jun 2026", "From the start to 30 Jun 2026", "Every record to now". */
export function periodWords(period: { from?: string | null; to?: string | null }) {
  const { from, to } = period
  if (!from && !to) return "Every record to now"
  const end = to ? fdate(`${lastDayOf(to)}T00:00:00Z`) : "now"
  return from ? `${fdate(from)} to ${end}` : `From the start to ${end}`
}

// --- the catalogue -------------------------------------------------------

export type Framework = ApiCatalogue["frameworks"][number]

/** Every requirement a test bears on, framework by framework. */
export const requirementsOf = (catalogue: ApiCatalogue | undefined, testId: string) =>
  (catalogue?.frameworks ?? []).flatMap((f) => f.controls.filter((c) => c.tests.includes(testId)).map((c) => ({ framework: f, control: c })))

/** Every requirement an evidence item bears on, framework by framework. */
export const requirementsFor = (catalogue: ApiCatalogue | undefined, itemId: string) =>
  (catalogue?.frameworks ?? []).flatMap((f) => f.controls.filter((c) => c.evidence.includes(itemId)).map((c) => ({ framework: f, control: c })))

/** What a pack for these frameworks holds: every item their requirements call on, and the known gaps always. */
export function packItems(catalogue: ApiCatalogue | undefined, frameworks: string[]) {
  const chosen = (catalogue?.frameworks ?? []).filter((f) => !frameworks.length || frameworks.includes(f.id))
  const ids = new Set(chosen.flatMap((f) => f.controls.flatMap((c) => c.evidence)))
  ids.add("known-gaps")
  return (catalogue?.evidence ?? []).filter((e) => ids.has(e.id))
}

/** The framework a choice names, or the first. */
export const frameworkOf = (catalogue: ApiCatalogue | undefined, id: string) =>
  catalogue?.frameworks.find((f) => f.id === id) ?? catalogue?.frameworks[0]

// --- links, with the choices a page keeps in the address --------------------

export type TestFilter = "all" | "failing" | "attention" | "passing"

export interface TestsParams {
  status: TestFilter
  framework: string
  /** The test open in the sheet. */
  test: string
}

export function testsHref(p: Partial<TestsParams> = {}) {
  const q = new URLSearchParams()
  if (p.status && p.status !== "all") q.set("status", p.status)
  if (p.framework) q.set("framework", p.framework)
  if (p.test) q.set("test", p.test)
  const s = q.toString()
  return `/audit/tests${s ? `?${s}` : ""}`
}

export type ControlFilter = "all" | ApiCatalogueControl["status"]

export interface ControlsParams {
  framework: string
  status: ControlFilter
  /** The requirement open in the sheet. */
  control: string
}

export function controlsHref(p: Partial<ControlsParams> = {}) {
  const q = new URLSearchParams()
  if (p.framework) q.set("framework", p.framework)
  if (p.status && p.status !== "all") q.set("status", p.status)
  if (p.control) q.set("control", p.control)
  const s = q.toString()
  return `/audit/controls${s ? `?${s}` : ""}`
}

export interface EvidenceParams {
  /** The period's first and last days, as date inputs hold them; empty for the whole record. */
  from: string
  to: string
  /** One realm, or every realm the role reads. */
  realm: string
  kind: "all" | ApiEvidenceItem["kind"]
  framework: string
}

export function evidencePageHref(p: Partial<EvidenceParams> = {}) {
  const q = new URLSearchParams()
  if (p.from) q.set("from", p.from)
  if (p.to) q.set("to", p.to)
  if (p.realm && p.realm !== "all") q.set("realm", p.realm)
  if (p.kind && p.kind !== "all") q.set("kind", p.kind)
  if (p.framework) q.set("framework", p.framework)
  const s = q.toString()
  return `/audit/evidence${s ? `?${s}` : ""}`
}

export const reviewsHref = (review?: string) => `/audit/reviews${review ? `?review=${encodeURIComponent(review)}` : ""}`
export const auditHref = (id: string) => `/audit/audits/${encodeURIComponent(id)}`
