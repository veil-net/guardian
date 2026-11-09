import { protocolFamily, RISKS, serviceName, tlsVersionNumber } from "@/components/console/inventory/vocabulary"
import type { ScopedService } from "@/hooks/use-inventory"
import type { InventoryBlocker, InventoryRisk } from "@/lib/guardian/api-types"

/**
 * The migration plan, worked out from the inventory alone: every pair at
 * critical or high risk, gathered into the changes that fix them (one per
 * server that must change, one per application that must), in two phases:
 * what is exposed now (critical) first, then what is open to harvest now,
 * decrypt later (high), each ranked by the at-risk flows its changes fix. No
 * route reports a plan; this reads the one the inventory implies.
 */

/** The plan's two phases, in the order they are done. */
export type Phase = "now" | "later"

export const PHASES: { key: Phase; name: string; tone: "bad" | "warn"; about: string }[] = [
  {
    key: "now",
    name: "Exposed now",
    tone: "bad",
    about: "Broken without a quantum computer: a NULL cipher suite, TLS 1.1 or older, or RSA key transport. Change these first.",
  },
  {
    key: "later",
    name: "Harvest now, decrypt later",
    tone: "warn",
    about: "Classical key exchange: traffic recorded today can be decrypted once a quantum computer exists. Ranked by at-risk flows.",
  },
]

/** What the change is: move off old TLS or a NULL cipher, offer a hybrid group, update a client, or find out. */
export type ChangeKind = "upgrade" | "hybrid" | "client" | "unclear"

export interface Change {
  key: string
  kind: ChangeKind
  who: InventoryBlocker
  realmId: string
  /** The server's `name:port`, or the application. */
  subject: string
  /** What the protocol moves to, for `upgrade`: "TLS 1.3". */
  target: string
  pairs: ScopedService[]
  worst: InventoryRisk
  /** Exposed now when any of its pairs is critical; else harvest now, decrypt later. */
  phase: Phase
  flows: number
  /** The most nodes any one of its pairs was observed on: at least this many. */
  machines: number
  /** Only the client must change, and a server it reaches already agrees post-quantum. */
  quickWin: boolean
}

const atRisk = (s: ScopedService) => s.risk === "critical" || s.risk === "high"

function kindOf(who: InventoryBlocker, pairs: ScopedService[]): ChangeKind {
  if (who === "client") return "client"
  if (who === "unclear") return "unclear"
  const oldTls = pairs.some((s) => (s.protocol === "tls" || s.protocol === "dtls") && s.tlsVersion !== null && tlsVersionNumber(s.tlsVersion) !== "1.3")
  if (oldTls || pairs.some((s) => s.group === "rsa")) return "upgrade"
  return "hybrid"
}

/** The plan: its changes, exposed now first and each phase by impact, and the at-risk pairs and flows they cover. */
export function planOf(services: ScopedService[]) {
  const risky = services.filter(atRisk)
  const groups = new Map<string, { who: InventoryBlocker; realmId: string; subject: string; pairs: ScopedService[] }>()
  for (const s of risky) {
    const who = s.blocker ?? "unclear"
    const subject = who === "client" ? (s.application ?? "an unidentified application") : serviceName(s)
    const key = `${who}|${s.realmId}|${subject}`
    const g = groups.get(key) ?? { who, realmId: s.realmId, subject, pairs: [] }
    g.pairs.push(s)
    groups.set(key, g)
  }
  const changes: Change[] = [...groups.entries()].map(([key, g]) => {
    const worst = g.pairs.reduce<InventoryRisk>((w, s) => (RISKS.indexOf(s.risk) < RISKS.indexOf(w) ? s.risk : w), "high")
    return {
      key,
      kind: kindOf(g.who, g.pairs),
      who: g.who,
      realmId: g.realmId,
      subject: g.subject,
      target: `${protocolFamily(g.pairs[0])} 1.3`,
      pairs: g.pairs,
      worst,
      phase: worst === "critical" ? "now" : "later",
      flows: g.pairs.reduce((n, s) => n + s.flows, 0),
      machines: Math.max(...g.pairs.map((s) => s.machines)),
      quickWin: g.who === "client" && g.pairs.some((s) => s.serverReady),
    }
  })
  changes.sort((a, b) => RISKS.indexOf(a.worst) - RISKS.indexOf(b.worst) || b.flows - a.flows || a.subject.localeCompare(b.subject))
  return { changes, atRisk: risky, flows: risky.reduce((n, s) => n + s.flows, 0) }
}

/** The change a pair is part of, and its step: its place in the plan, counted from 1. */
export function stepOf(changes: Change[], pairKey: string) {
  const i = changes.findIndex((c) => c.pairs.some((p) => p.key === pairKey))
  return i < 0 ? null : { change: changes[i], step: i + 1 }
}

/** What a change asks for, in words without its subject (a sheet that names it already): "Upgrade to TLS 1.3 with hybrid key exchange". */
export function changeWords(c: Change) {
  switch (c.kind) {
    case "upgrade":
      return `Upgrade to ${c.target} with hybrid key exchange`
    case "hybrid":
      return "Enable hybrid key exchange on the server"
    case "client":
      return `Update ${c.subject} on ${c.machines === 1 ? "1 node" : `${c.machines} nodes`}`
    default:
      return "Identify the side blocking post-quantum"
  }
}
