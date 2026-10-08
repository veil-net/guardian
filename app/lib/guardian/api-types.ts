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
}

export interface ApiRealmTelemetry {
  configured: boolean
  nodes: { node: ApiNode; telemetry: ApiTelemetry }[]
}

export interface CommissionBody {
  name: string
  description?: string
  publicAddr?: string
  address?: string
  taints?: string[]
}
