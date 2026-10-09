/**
 * What the API's operator routes return, as the console receives them through
 * the BFF. Paths name overlay realms throughout — `/realms/...` is never the
 * Keycloak realm.
 */

export interface ApiGuardian {
  adopted: boolean
  guardianId?: string | null
  guardianName?: string
  tier?: string | null
  realmId?: string
  genesis?: string
  parent?: string
  pathLen?: number
  notAfter?: string
  severedAt?: string | null
  /** Renewal of this guardian's own delegation: offline when the credential carries no renewal pair. */
  renewal?: "online" | "offline" | "failed"
  /** Whether the delegation has lapsed or the link above was severed. Nothing here stops when it is. */
  cut?: boolean
  lastRenewalAt?: string | null
  lastRenewalError?: string | null
  issuedAt?: string
}

export interface ApiHealth {
  status: string
  checks: Record<string, { status: string; latencyMs?: number }>
}

export interface ApiRealm {
  id: string
  parentRealmId: string | null
  depth: number
  name: string
  description: string
  realmId: string
  rootPublicKey: string
  notAfter: string
  pathLen: number
  cidr: string
  status: string
  createdBy: string
  createdAt: string
  archivedAt: string | null
}

export interface ApiNode {
  id: string
  realmId: string
  name: string
  description: string
  anchorId: string
  role: string
  publicAddr: string | null
  address: string | null
  notAfter: string
  exports: boolean
  status: string
  issuedBy: string
  issuedAt: string
  revokedBy: string | null
  revokedAt: string | null
  lastRenewedAt: string | null
}

export interface ApiRenewal {
  at: string
  outcome: string
  reason: string | null
  sourceAddr: string | null
  presentedAnchorId: string | null
}

export interface ApiTelemetry {
  reporting: boolean
  lastSeen: string | null
  connections: number | null
  peersKnown: number | null
  neighbours: number | null
  /** anchor's Reachability enum: 1 unknown, 2 public, 3 cone NAT, 4 symmetric NAT. */
  reachability: number | null
  overlayMtuBytes: number | null
  routesServed: number | null
  relayCircuits: number | null
  /** Which path the figures came from: the realm's observer, the node's OTLP export, or neither. */
  source: "in-band" | "otlp" | null
  /** In-band only. */
  uptimeSeconds: number | null
  /** The observer's last attempt, and why it failed if it did. */
  inBand: { askedAt: string | null; failure: string | null }
  /** When the node's own OTLP export was last sampled, whichever source the figures came from. */
  otlpLastSeen: string | null
}

/** Where the realm's observer stands: see the API's `InBandState`. */
export type ApiInBandState = "running" | "starting" | "withheld" | "failed" | "off"

export interface ApiRealmTelemetry {
  /** The OTLP path's store: ok, down when it did not answer, none when not configured. */
  prometheus: "ok" | "down" | "none"
  inBand: { state: ApiInBandState; reason: string | null }
  nodes: { node: ApiNode; telemetry: ApiTelemetry }[]
}

export interface CommissionBody {
  name: string
  description?: string
  publicAddr?: string
  address?: string
  taints?: string[]
}
