"use client"

/**
 * How every Protect page says a node: its state as the dot and the word,
 * how it is reached, its credential as the meter, whether it observes, and
 * who owns it. One place, so the overview, Nodes, Telemetry, Access and a
 * realm's page agree.
 */
import { cn } from "cn"

import { Meter, StatusDot } from "@/components/console/primitives"
import { plural } from "@/lib/guardian/format"
import type { NodeView } from "@/hooks/use-console"
import type { ApiAccount } from "@/lib/guardian/api-types"
import { meterTone, type Tone } from "@/lib/guardian/tone"
import type { ConfluxNode, NodeTelemetry, Reachability } from "@/lib/guardian/types"
import type { ById } from "@/lib/query"

/**
 * Why a node needs attention, worst first; null when it does not. Protect's
 * overview lists them, and Manage counts each person's.
 */
export function careOf({ n, t }: { n: NodeView; t: NodeTelemetry }): { tone: Tone; why: string; rank: number } | null {
  if (n.days < 0) return { tone: "bad", why: `Credential expired ${plural(-n.days, "day")} ago · renews on next start`, rank: 0 }
  if (n.block) return { tone: "bad", why: `Blocked: “${n.block.reason}”`, rank: 1 }
  if (n.days <= 7) return { tone: "warn", why: `Credential expires in ${plural(n.days, "day")} · last renewed ${n.renewedAgo}`, rank: 2 }
  if (t.silent && t.why !== "export off") return { tone: "muted", why: t.why === "never reported" ? "Never reported" : "Not reporting", rank: 3 }
  if (!n.exports) return { tone: "muted", why: "Commissioned without telemetry export", rank: 4 }
  return null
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
}

/** When a node last reported: for one not reporting, "Never" when it never has, else a dash beside its state, which says why. */
export const heard = (t: NodeTelemetry) => (!t.silent ? t.last : t.why === "never reported" ? "Never" : "—")

/**
 * A node's state now: revoked, blocked, not reporting (and why), or connected.
 * Its credential is the meter's to say, beside it.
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

/** Shared message shown on signing dialogs when anchord is unavailable. */
export const SIGNER_DOWN = "The signer is down, so nothing can be signed. Restart the api container."

/** The order a breakdown lists them: reached directly first, relayed after, not known last. */
export const REACH_ORDER: Reachability[] = ["public", "cone NAT", "symmetric NAT", "unknown"]

/** How it is reached now, and the circuits it relays: "Public · relays 9", "Symmetric NAT". */
export function reachedText(t: NodeTelemetry) {
  if (t.silent) return "—"
  const reach = t.reach === "public" ? "Public" : REACH_WORD[t.reach]
  return t.relay > 0 ? `${reach} · relays ${t.relay}` : reach
}

/** Its credential, short: "27 d", "Expired", "Revoked". */
export function credShort(n: Pick<NodeView, "revoked" | "days">) {
  if (n.revoked) return "Revoked"
  return n.days < 0 ? "Expired" : `${n.days} d`
}

/**
 * A credential, as it always reads: the meter in its time-left colour (the
 * accent while it is healthy), and its days beside it in the page's colour.
 */
export function CredentialMeter({ n, className }: { n: NodeView; className?: string }) {
  return (
    <span className={cn("flex min-w-0 items-center gap-2", className)}>
      <span className="min-w-10 flex-1">
        <Meter value={n.pct} tone={meterTone(n.credTone)} label={`${n.name} credential remaining`} />
      </span>
      <span className={cn("w-13 shrink-0 text-right font-mono text-xs tabular-nums", n.revoked && "text-muted-foreground")}>{credShort(n)}</span>
    </span>
  )
}

/** Whether its observer reports: on and reporting, on and not reporting, or off. */
export function observerOf(n: Pick<ConfluxNode, "flows"> & { revoked: boolean }, t: NodeTelemetry) {
  if (n.revoked) return null
  if (!n.flows) return "Off" as const
  return t.silent ? ("Not reporting" as const) : ("Observing" as const)
}

/** What an observer says as a node's dot and word: observing is good, anything else quiet. */
export const observerMark = (word: NonNullable<ReturnType<typeof observerOf>>): MachineState => ({
  tone: word === "Observing" ? "ok" : "muted",
  word,
})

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

export type MachineFilter = "all" | "connected" | "silent" | "expiring" | "blocked" | "revoked"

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
