import { protocolFamily, RISKS, serviceName } from "@/components/console/inventory/vocabulary"
import type { ScopedService } from "@/hooks/use-inventory"
import type { InventoryBlocker, InventoryRisk } from "@/lib/guardian/api-types"

/**
 * The migration plan, worked out from the inventory alone: every pair at
 * critical or high risk, gathered into the changes that fix them (one per
 * server that must change, one per application that must), ranked by the
 * at-risk flows each one fixes. No route reports a plan; this reads the one
 * the inventory implies.
 */

/** What the change is: encrypt what goes in the clear, move off old TLS, offer a hybrid group, update a client, or find out. */
export type ChangeKind = "encrypt" | "upgrade" | "hybrid" | "client" | "unclear"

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
  flows: number
  /** The most machines any one of its pairs was seen on: at least this many. */
  machines: number
  /** Only the client must change, and a server it reaches already agrees post-quantum. */
  quickWin: boolean
}

const atRisk = (s: ScopedService) => s.risk === "critical" || s.risk === "high"

function kindOf(who: InventoryBlocker, pairs: ScopedService[]): ChangeKind {
  if (who === "client") return "client"
  if (who === "unclear") return "unclear"
  if (pairs.some((s) => s.keyExchange === "none")) return "encrypt"
  const oldTls = pairs.some((s) => (s.protocol === "tls" || s.protocol === "dtls") && s.tlsVersion !== null && s.tlsVersion !== "1.3")
  if (oldTls || pairs.some((s) => s.group === "rsa")) return "upgrade"
  return "hybrid"
}

/** The plan: its changes, highest impact first, and the at-risk pairs and flows they cover. */
export function planOf(services: ScopedService[]) {
  const risky = services.filter(atRisk)
  const groups = new Map<string, { who: InventoryBlocker; realmId: string; subject: string; pairs: ScopedService[] }>()
  for (const s of risky) {
    const who = s.blocker ?? "unclear"
    const subject = who === "client" ? (s.application ?? "an unnamed application") : serviceName(s)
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
      flows: g.pairs.reduce((n, s) => n + s.flows, 0),
      machines: Math.max(...g.pairs.map((s) => s.machines)),
      quickWin: g.who === "client" && g.pairs.some((s) => s.serverReady),
    }
  })
  changes.sort((a, b) => b.flows - a.flows || RISKS.indexOf(a.worst) - RISKS.indexOf(b.worst) || a.subject.localeCompare(b.subject))
  return { changes, atRisk: risky, flows: risky.reduce((n, s) => n + s.flows, 0) }
}
