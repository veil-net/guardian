/**
 * What the API's operator routes return, as the console receives them through
 * the BFF. Paths name overlay realms throughout — `/realms/...` is never the
 * Keycloak realm.
 */

import type { Powers } from "./types"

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
  /** Where operators block, move and route nodes: the console, or the CLI. */
  control?: "console" | "cli"
  /** Which powers this guardian's own delegation grants. Null when the chain could not be read just now. */
  powers?: Powers | null
}

/** `GET /auth/me`: who the API reads the current token as. */
export interface ApiMe {
  subject: string
  username: string
  email?: string | null
  roles: string[]
  expiresAt?: string
}

/** One account, as `GET /accounts` lists it. People live in Keycloak; this is the API's reading. */
export interface ApiAccount {
  id: string
  username: string
  firstName: string
  lastName: string
  email: string | null
  enabled: boolean
  /** The highest guardian role held, or none. */
  role: "guardian-admin" | "guardian-manager" | "guardian-auditor" | "guardian-user" | null
  createdAt: string | null
  /** What Keycloak still asks at sign-in: CONFIGURE_TOTP, UPDATE_PASSWORD. */
  pending: string[]
  federated: boolean
  /** Why guardian will not change this account, when it will not. */
  protected: string | null
  self: boolean
}

export interface ApiAccounts {
  mode: "standalone" | "brokered"
  accounts: ApiAccount[]
}

export interface ApiCreatedAccount {
  account: ApiAccount
  /** Shown once, to be handed over. */
  temporaryPassword: string
}

export type ApiAccountAction = "created" | "role-changed" | "disabled" | "enabled" | "password-reset" | "deleted" | "signed-out"

export interface ApiAccountEvent {
  id: string
  at: string
  actor: string
  action: ApiAccountAction
  target: string
  details: { role?: string | null; from?: string | null; to?: string | null }
  sourceAddr: string | null
}

/** `GET /realms/:id/blocks`: one block in force, as the realm's admin node holds it. */
export interface ApiBlock {
  anchorId: string
  /** The node it is, when this guardian commissioned it. */
  nodeId: string | null
  nodeName: string | null
  /** The member that signed it: the realm's admin node, or an operator's CLI anchor. */
  issuer: string
  since: string
  /** Null: until it is unblocked. */
  until: string | null
  reason: string
}

/** `POST /realms/:id/nodes/:id/block`: what blocking it did. */
export interface ApiBlocked {
  nodeId: string
  anchorId: string
  reason: string
  until: string | null
  /** How many members it reached as it spread; the rest are handed it when next heard from. */
  reached: number
}

/** `GET`/`PUT /realms/:id/nodes/:id/taints`: where a node sits, for an admin. */
export interface ApiCompartments {
  nodeId: string
  /** What it was commissioned into and renews with. Empty: the realm's default compartment. */
  commissioned: string[]
  /** Where an admin last moved it, which is where it is. Null: never moved. */
  moved: { taints: string[]; gen: string; at: string; by: string } | null
}

/** `GET`/`PUT /realms/:id/nodes/:id/subnets`: what a node serves to its realm, as it says. */
export interface ApiSubnets {
  nodeId: string
  /** The list as it was named: interface names, private networks, `*`. */
  entries: string[]
  /** Whose list: the machine's own configuration, this console, or an operator's CLI. */
  source: "machine" | "console" | "cli"
  /** The member whose order wrote it, and when. Null for the machine's own. */
  by: string | null
  at: string | null
  /** Entries matching nothing on the machine now, not offered until they do. */
  withheld: string[]
  /** The networks offered now. */
  offered: string[]
}

/** `POST /realms/:id/control-credentials`: an operator's control credential, in CLI mode. */
export interface ApiControlCredential {
  realmId: string
  /** The anchor guardian minted for it, as `conflux status` prints it. */
  anchorId: string
  powers: ("block" | "taint" | "subnets")[]
  /** The compartment it is issued in, which nobody else's contains. */
  taint: string
  notAfter: string
  /** The fixed-term conflux manifest, base64 of the JSON: `conflux enrol --manifest` reads it. */
  manifest: string
}

export type ApiControlAction = "blocked" | "unblocked" | "taints-moved" | "subnets-set" | "credential-issued"

/** `GET /realms/:id/control-events`: one action an operator took, refusals included. */
export interface ApiControlEvent {
  id: string
  at: string
  actor: string
  nodeId: string | null
  action: ApiControlAction
  outcome: "done" | "refused" | "failed"
  details: Record<string, unknown>
  message: string | null
  sourceAddr: string | null
}

export interface CreateAccountBody {
  username: string
  firstName: string
  lastName: string
  email?: string
  role: ApiAccount["role"]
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
  /** Whether its export block turned flow records on. */
  flows: boolean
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

/** One renewal in an overlay realm's record (`GET /realms/:id/renewals`). */
export interface ApiRealmRenewal extends ApiRenewal {
  nodeId: string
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
  /** Which path the figures came from: the realm's admin node, the node's OTLP export, or neither. */
  source: "in-band" | "otlp" | null
  /** In-band only. */
  uptimeSeconds: number | null
  /** The admin node's last attempt, and why it failed if it did. */
  inBand: { askedAt: string | null; failure: string | null }
  /** When the node's own OTLP export was last sampled, whichever source the figures came from. */
  otlpLastSeen: string | null
}

/** Where the realm's admin node stands: see the API's `InBandState`. */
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
  /** Flow records in the export block; on unless false. */
  flows?: boolean
}

/** One of a member's own samples, from its last in-band answer. */
export interface ApiInBandSample {
  name: string
  labels: Record<string, string>
  kind: "counter" | "gauge" | "observations"
  value: number | null
  observations: { count: number; sum: number; min: number; max: number } | null
}

/** `GET /realms/:id/nodes/:id/in-band`: the admin node's last answer, whole. */
export interface ApiNodeInBand {
  inBand: { state: ApiInBandState; reason: string | null }
  askedAt: string | null
  failure: string | null
  answer: {
    at: string
    uptimeSeconds: number
    peersKnown: number
    connections: number
    reachability: number | null
    mtu: number | null
    truncated: boolean
    samples: ApiInBandSample[]
    routes: { prefix: string; via: string[]; state: "served" | "accepted" | "refused" | "unknown"; reason: string }[]
  } | null
}

export type MetricUnit = "count" | "per_second" | "bytes" | "bytes_per_second" | "seconds" | "reachability"

/** One chart of a node's history, as the API ran it against Prometheus. */
export interface ApiMetricChart {
  id: string
  group: string
  title: string
  unit: MetricUnit
  series: { key: string; label: string; points: [number, number][] }[]
  breakdown: { label: string; mean: number }[] | null
}

/** `GET /realms/:id/nodes/:id/metrics?range=`. */
export interface ApiNodeHistory {
  prometheus: "ok" | "down" | "none"
  range?: string
  start?: number
  end?: number
  step?: number
  charts?: ApiMetricChart[]
}

export interface ApiFlow {
  peer: string
  peerName: string | null
  transport: string
  source: string
  destination: string
  port: string | null
  sourceIpv4: string | null
  destinationIpv4: string | null
  outBytes: number
  inBytes: number
  outPackets: number
  inPackets: number
}

/** `GET /realms/:id/nodes/:id/flows?window=`, auditor and above. */
export interface ApiNodeFlows {
  prometheus: "ok" | "down" | "none"
  exportsFlows: boolean
  window: string
  flows?: ApiFlow[]
  circuits?: { from: string; fromName: string | null; next: string; nextName: string | null; bytes: number }[]
  total?: number
}

/** `GET /realms/:id/telemetry/hour`: a realm's last hour, summed across its nodes. */
export interface ApiRealmHour {
  prometheus: "ok" | "down" | "none"
  start?: number
  end?: number
  connections?: [number, number][]
  relay?: [number, number][]
}
