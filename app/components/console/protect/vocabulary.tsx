"use client"

/**
 * How every Protect page says a node: its state as the dot and the word,
 * how it is reached, its credential as the meter, whether it observes, and
 * who owns it. One place, so the overview, Nodes, Telemetry, Access and a
 * realm's page agree.
 */
import { cn } from "cn"

import type { TileCount } from "@/components/console/figure-tiles"
import { Meter, StatusDot } from "@/components/console/primitives"
import { plural } from "@/lib/guardian/format"
import type { NodeView } from "@/hooks/use-console"
import type { ApiAccount } from "@/lib/guardian/api-types"
import { meterTone, type Tone } from "@/lib/guardian/tone"
import type { ConfluxNode, NodeKind, NodeTelemetry, Reachability } from "@/lib/guardian/types"
import type { ById } from "@/lib/query"

/**
 * Why a node needs attention, worst first; null when it does not. Protect's
 * overview lists them, and Manage counts each person's. Its credential's clock
 * is read as `due`, which asks nothing for a phone; and a phone that is away,
 * or was commissioned without telemetry, is as a phone is: only a block on
 * one needs someone.
 */
export function careOf({ n, t }: { n: NodeView; t: NodeTelemetry }): { tone: Tone; why: string; rank: number } | null {
  if (n.due === "expired") return { tone: "bad", why: `Credential expired ${plural(-n.days, "day")} ago · renews on next start`, rank: 0 }
  if (n.block) return { tone: "bad", why: `Blocked: “${n.block.reason}”`, rank: 1 }
  if (n.isPhone) return null
  if (n.due === "soon") return { tone: "warn", why: `Credential expires in ${plural(n.days, "day")} · last renewed ${n.renewedAgo}`, rank: 2 }
  if (t.silent && t.why !== "export off") return { tone: "muted", why: t.why === "never reported" ? "Never reported" : "Not reporting", rank: 3 }
  if (!n.exports) return { tone: "muted", why: "Commissioned without telemetry export", rank: 4 }
  return null
}

/** What a node's device is, in a word: the choice at commissioning, and the Nodes CSV's column. */
export const DEVICE_WORD: Record<NodeKind, string> = { machine: "Computer", phone: "Phone" }

/** A phone, marked as one beside its name: quiet, since what it is is no state. Nothing for a computer. */
export function PhoneMark({ n, className }: { n: Pick<NodeView, "isPhone">; className?: string }) {
  if (!n.isPhone) return null
  return <span className={cn("shrink-0 font-sans text-xs font-normal text-muted-foreground", className)}>{DEVICE_WORD.phone}</span>
}

export interface MachineState {
  tone: Tone
  word: string
}

/** Why a node is not reporting, in the words its state shows. */
const SILENT: Record<Extract<NodeTelemetry, { silent: true }>["why"], string> = {
  revoked: "Revoked",
  "export off": "Telemetry off",
  "never reported": "Never reported",
  "not heard from": "Not reporting",
  away: "Away",
}

/**
 * Whether a node says nothing because it is a phone that is away: asleep,
 * switched off or out of reach, which is what a phone does and no fault.
 * Every count and filter of nodes not reporting leaves these out.
 */
export const isAway = (t: NodeTelemetry) => t.silent && t.why === "away"

/**
 * A node's state now: revoked, blocked, not reporting (and why; a phone, away),
 * or connected. Its credential is the meter's to say, beside it.
 */
export function machineState(n: Pick<NodeView, "revoked" | "block">, t: NodeTelemetry): MachineState {
  if (n.revoked) return { tone: "muted", word: "Revoked" }
  if (n.block) return { tone: "bad", word: "Blocked" }
  if (t.silent) return { tone: "muted", word: SILENT[t.why] }
  return { tone: "ok", word: "Connected" }
}

/** The dot and the word, as a node's state always reads. */
export function StateMark({ state, className }: { state: MachineState; className?: string }) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
      <StatusDot tone={state.tone} className="size-2" />
      <span className="truncate">{state.word}</span>
    </span>
  )
}

/** anchor's reachability classes, as a person reads them. */
export const REACH_WORD: Record<Reachability, string> = {
  public: "Public address",
  "cone NAT": "Cone NAT",
  "symmetric NAT": "Symmetric NAT",
  unknown: "Unknown",
}

/** The same in running text: "· cone NAT · last seen 20s ago". */
export const REACH_SAID: Record<Reachability, string> = {
  public: "public address",
  "cone NAT": "cone NAT",
  "symmetric NAT": "symmetric NAT",
  unknown: "reachability unknown",
}

/** The order a breakdown lists them: reached directly first, relayed after, not known last. */
export const REACH_ORDER: Reachability[] = ["public", "cone NAT", "symmetric NAT", "unknown"]

/** How it is reached now, and the circuits it relays: "Public · relays 9", "Symmetric NAT". */
export function reachedText(t: NodeTelemetry) {
  if (t.silent) return "—"
  const reach = t.reach === "public" ? "Public" : REACH_WORD[t.reach]
  return t.relay > 0 ? `${reach} · relays ${t.relay}` : reach
}

/** Its credential, short: "27 d", "Expired", "Revoked"; a phone's past its date, "Lapsed". */
export function credShort(n: Pick<NodeView, "revoked" | "days" | "lapsed">) {
  if (n.revoked) return "Revoked"
  if (n.lapsed) return "Lapsed"
  return n.days < 0 ? "Expired" : `${n.days} d`
}

/** What "lapsed" means, where a tile counts it: the tip beside the tile's label. */
export const LAPSED_INFO = {
  label: "About lapsed credentials",
  text: "A phone's credential past its date is lapsed, not expired: the phone renews it when KyberSpace next starts, and keeps its address.",
}

/** Its credential's time left as an attention item says it: "Expired", "3 d"; none while its clock asks nothing (`due`). */
export function dueShort(n: Pick<NodeView, "due" | "days">) {
  if (n.due === "expired") return "Expired"
  return n.due === "soon" ? `${n.days} d` : undefined
}

/**
 * How the credentials of nodes in service stand: those whose clock asks
 * something of an operator (`due`), the phones past their date apart from
 * them, and the rest.
 */
export function credentialTally(nodes: Pick<NodeView, "due" | "lapsed">[]) {
  const expired = nodes.filter((n) => n.due === "expired").length
  const soon = nodes.filter((n) => n.due === "soon").length
  const lapsed = nodes.filter((n) => n.lapsed).length
  return { expired, soon, lapsed, healthy: nodes.length - expired - soon - lapsed }
}

/**
 * A credential, as it always reads: the meter in its time-left colour (the
 * accent while it is healthy), and its days beside it in the page's colour;
 * muted, the word and the meter, once revoked or lapsed on a phone.
 */
export function CredentialMeter({ n, className }: { n: NodeView; className?: string }) {
  return (
    <span className={cn("flex min-w-0 items-center gap-2", className)}>
      <span className="min-w-10 flex-1">
        <Meter value={n.pct} tone={meterTone(n.credTone)} label={`${n.name} credential remaining`} />
      </span>
      <span className={cn("w-13 shrink-0 text-right font-mono text-xs tabular-nums", (n.revoked || n.lapsed) && "text-muted-foreground")}>{credShort(n)}</span>
    </span>
  )
}

/** Whether its observer reports: on and reporting, on and not reporting (a phone's, away), or off. */
export function observerOf(n: Pick<ConfluxNode, "flows"> & { revoked: boolean }, t: NodeTelemetry) {
  if (n.revoked) return null
  if (!n.flows) return "Off" as const
  if (isAway(t)) return "Away" as const
  return t.silent ? ("Not reporting" as const) : ("Observing" as const)
}

/** Nodes in service by whether they report: connected, not reporting, and the phones that are away. */
export interface ReportingTally {
  connected: number
  silent: number
  away: number
}

/**
 * How many nodes in service report, over rows of a node and what it says
 * (`{ n, t }`, revoked ones left out by the caller): `connected`, `away` the
 * phones that say nothing, and `silent` every other node that says nothing.
 * The three sum to the rows, so "N of M reporting" keeps every node in M.
 */
export function reportingTally(rows: { t: NodeTelemetry }[]): ReportingTally {
  const away = rows.filter(({ t }) => isAway(t)).length
  const connected = rows.filter(({ t }) => !t.silent).length
  return { connected, silent: rows.length - connected - away, away }
}

/**
 * A tally as a figure tile draws it: its bar and its counts, the nodes that
 * report said as `heard` ("connected", "reporting"). The away part is there
 * only when a phone is away, so a fleet with none reads as it always has.
 */
export function reportingTile({ connected, silent, away }: ReportingTally, heard: "connected" | "reporting") {
  const counts: TileCount[] = [
    { key: heard, tone: "ok", n: connected, word: heard },
    { key: "silent", tone: "muted", n: silent, word: "not reporting" },
    ...(away ? [{ key: "away", tone: "muted" as const, n: away, word: "away" }] : []),
  ]
  return {
    bar: {
      label: `${connected} ${heard}, ${silent} not reporting${away ? `, ${away} away` : ""}`,
      parts: [
        { key: heard, value: connected, tone: "ok" as const },
        { key: "silent", value: silent, tone: "muted" as const },
        { key: "away", value: away, tone: "muted" as const },
      ],
    },
    counts,
  }
}

/** A tally in running text after its figure: "of 6", "of 6 · 1 not reporting · 1 away". */
export function reportingSaid({ connected, silent, away }: ReportingTally) {
  const of = connected + silent + away
  return `of ${of}${silent ? ` · ${silent} not reporting` : ""}${away ? ` · ${away} away` : ""}`
}

/** A person's name as the console shows it: their name, else their username. */
export const personName = (a: Pick<ApiAccount, "firstName" | "lastName" | "username">) =>
  `${a.firstName} ${a.lastName}`.trim() || a.username

/**
 * Who owns a node, by name where the people can be read (an
 * auditor and up), by username otherwise.
 */
export function ownerName(owner: ConfluxNode["owner"], people?: ById<ApiAccount>) {
  const person = people?.[owner.subject]
  return person ? personName(person) : (owner.username ?? `${owner.subject.slice(0, 8)}…`)
}

export type MachineFilter = "all" | "connected" | "silent" | "away" | "expiring" | "blocked" | "revoked"

/** What the Nodes page's address holds: the filter, the realm and the owner, so a link opens any of them. */
export interface MachinesParams {
  filter: MachineFilter
  realm: string
  owner: string
}

/** A realm's page. */
export const realmHref = (id: string) => `/protect/realms/${encodeURIComponent(id)}`

/** The Nodes page with these choices: what a link to it says. */
export function machinesHref(p: Partial<MachinesParams>) {
  const q = new URLSearchParams()
  if (p.filter && p.filter !== "all") q.set("filter", p.filter)
  if (p.realm) q.set("realm", p.realm)
  if (p.owner) q.set("owner", p.owner)
  const s = q.toString()
  return `/protect/nodes${s ? `?${s}` : ""}`
}
