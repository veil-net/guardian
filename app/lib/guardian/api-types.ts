/**
 * What the API's operator routes return, as the console receives them through
 * the BFF. Paths name overlay realms throughout — `/realms/...` is never the
 * Keycloak realm.
 */

import type { IdpPolicyProvenance } from "./idp"
import type {
  AccountRealmScope,
  CredentialRefusal,
  HumanRealmScope,
  NodeFallback,
  Permission,
  Powers,
  RealmScope,
  ResourceCatalogueEntry,
  RoleId,
  ServiceAccountScope,
} from "./types"

export interface ApiQuotas {
  maxNodes: number
  maxRealms: number
  nodesUnlimited?: boolean
  realmsUnlimited?: boolean
  activeNodes: number
  activeSubRealms: number
}

export interface ApiGuardian {
  adopted: boolean
  /** How long a node credential is signed for: `GUARDIAN_NODE_CREDENTIAL_DAYS`. */
  nodeCredentialDays: number
  /** How long a sub-realm delegation is signed for: `GUARDIAN_DELEGATION_DAYS`. */
  delegationDays: number
  /** How long before its end a delegation, this guardian's own or a sub-realm's, is renewed: `GUARDIAN_RENEWAL_LEAD_DAYS`. */
  renewalLeadDays: number
  /** How many days the flow store keeps each observed flow record: `GUARDIAN_RECORD_RETENTION_DAYS`. */
  recordRetentionDays: number
  /** The mounted credential the API refused at its last start, and why; null when it refused none. */
  credentialRefused: CredentialRefusal | null
  /** The mounted credential the signer has not answered for yet, since when, and its last answer; the API asks again until it does. */
  credentialUnchecked: CredentialRefusal | null
  guardianId?: string | null
  guardianName?: string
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
  /** Customer-usable subtree quotas and live usage counts. */
  quotas?: ApiQuotas | null
}

/** Active sub-realm allocation returned for scoped `guardian-manager` principals on `GET /auth/me`. */
export interface ApiRealmMembership {
  realmId: string
  realmName: string
  access: "viewer" | "operator"
}

/** `GET /auth/me`: who the API reads the current token as. */
export interface ApiMe {
  subject: string
  username: string
  email?: string | null
  roles: string[]
  permissions?: Permission[]
  kind?: "human" | "service"
  realmScope?: HumanRealmScope | RealmScope
  memberships?: ApiRealmMembership[]
  expiresAt?: string
  /**
   * A person's answer to the console's "Connect your AI" step: `due` until
   * they connect an agent or skip it, `none` for a role with no agent of its own.
   */
  onboarding?: ApiOnboarding
}

/** `GET /auth/me`'s `onboarding`. */
export type ApiOnboarding = "due" | "connected" | "skipped" | "none"

/** Minimal user directory entry returned by `GET /accounts/owners` for node ownership assignment. */
export interface ApiOwnerEntry {
  id: string
  username: string
  firstName: string
  lastName: string
  enabled: boolean
}

export type StackChecklistKey = "bootstrap-admin" | "idp-outage"

export interface ApiStackChecklistRecord {
  key: StackChecklistKey
  note: string
  completedByUsername: string | null
  completedAt: string
}

export interface ApiReplaceBootstrapAdminResult extends ApiStackChecklistRecord {
  breakGlassUsername: string
  bootstrapDisabled: boolean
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
  role: RoleId | null
  createdAt: string | null
  /** What Keycloak still asks at sign-in: CONFIGURE_TOTP, UPDATE_PASSWORD. */
  pending: string[]
  federated: boolean
  /** Why guardian will not change this account, when it will not. */
  protected: string | null
  self: boolean
  /** Their last sign-in, from Keycloak's records as guardian keeps them; null when there is none, or none read. */
  lastSignInAt: string | null
  /** Locked out by Keycloak's brute-force detection; null when Keycloak's records have not been read. */
  lockedOut: boolean | null
  /** Holds guardian-external-auditor: reaches the audits they are a member of, and nothing else. */
  externalAuditor: boolean
  /** For `guardian-manager` accounts, whether they reach all realms or only allocated sub-realms. */
  realmScope?: AccountRealmScope | null
  /**
   * When it was disabled and by whom (a username, or a Keycloak id when the
   * admin's token carried none), from guardian's record of the disable: set
   * only while it is disabled and that disable is the latest enable or
   * disable made here; null otherwise, and for one disabled in Keycloak's own console.
   */
  disabledAt: string | null
  disabledBy: string | null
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

/** `POST /realms/:id/nodes/:id/owner-account`: a user made together with the node they own. */
export interface ApiCreatedOwner extends ApiCreatedAccount {
  node: ApiNode
}

/** Who a manager makes with a node: a user, so no role is asked. */
export type OwnerAccountBody = Omit<CreateAccountBody, "role">

export type ApiAccountAction =
  | "created"
  | "role-changed"
  | "disabled"
  | "enabled"
  | "password-reset"
  | "deleted"
  | "signed-out"
  | "unlocked"

export interface ApiAccountEvent {
  id: string
  at: string
  actor: string
  action: ApiAccountAction
  target: string
  /** How Keycloak answered: the record is written before it is asked. `pending`: never settled. */
  outcome: "done" | "failed" | "pending"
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

/** `GET /realms/:id/quarantines`: a soft quarantine in force on the realm's admin node. */
export interface ApiQuarantine {
  anchorId: string
  nodeId: string | null
  nodeName: string | null
  issuer: string
  since: string
  until: string | null
  reason: string
  allowPeers: string[]
  allowPrefixes: string[]
  /** Empty for callers lacking `node-control:write` (compartments are sealed). */
  allowTaints: string[]
  /** Always present so redacted callers still see how many compartments are exempted. */
  allowTaintCount: number
}

/** `POST /realms/:id/nodes/:id/quarantine`: what soft-quarantining it did. */
export interface ApiQuarantined {
  nodeId: string
  anchorId: string
  reason: string
  until: string | null
  allowPeers: string[]
  allowPrefixes: string[]
  allowTaintCount: number
  reached: number
}

/** `POST /realms/:id/nodes/:id/kill-flows`: what killing flows on it did. */
export interface ApiKillFlows {
  nodeId: string
  anchorId: string
  flowsKilled: number
  rstsSent: number
}

/** `POST /realms/:id/nodes/:id/rekey`: what rekeying it did. */
export interface ApiRekey {
  nodeId: string
  anchorId: string
  sessionsRotated: number
  certRotated: boolean
}

/** One flow entry returned inside an ephemeral forensic snapshot. */
export interface ApiSnapshotFlowEntry {
  source: string
  role: string
  ipProtocol: number
  service: string
  port: number
  protocol: string
  application: string
  keyExchange: string
  group: string
  standing: string
  tlsVersion: string
  cipherSuite: string
  process: string
  unit: string
  user: string
  flows: number
  firstSeen: string | null
  lastSeen: string | null
}

/** `POST /realms/:id/nodes/:id/snapshot`: an ephemeral live flow + optional CBOM snapshot. */
export interface ApiSnapshot {
  nodeId: string
  anchorId: string
  observerRunning: boolean
  truncated: boolean
  activeFlows: number
  activeSessions: number
  entries: ApiSnapshotFlowEntry[]
  cbom: string | null
}

/** `GET`/`PUT /realms/:id/nodes/:id/taints`: where a node sits, for an admin. */
export interface ApiCompartments {
  nodeId: string
  /** What it was commissioned into and renews with. Empty: the realm's default compartment. */
  commissioned: string[]
  /** Where an admin last moved it, which is where it is. Null: never moved. */
  moved: { taints: string[]; gen: string; at: string; by: string } | null
}

/** `GET /realms/:id/compartments`: every active node's, in one read, with its name. Admin. */
export interface ApiRealmCompartments extends ApiCompartments {
  name: string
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
  powers: ("block" | "taint" | "subnets" | "policy" | "data" | "defense")[]
  /** The compartment it is issued in, which nobody else's contains. */
  taint: string
  notAfter: string
  /** The fixed-term conflux manifest, base64 of the JSON: `conflux enrol --manifest` reads it. */
  manifest: string
}

export type ApiControlAction =
  | "blocked"
  | "unblocked"
  | "quarantined"
  | "unquarantined"
  | "flows-killed"
  | "rekeyed"
  | "snapshot-collected"
  | "taints-moved"
  | "subnets-set"
  | "credential-issued"
  | "owner-changed"
  | "fallback-changed"
  | "storage-changed"
  | "node-deleted"
  | "policy-published"
  | "policy-updated"
  | "policy-paused"
  | "policy-resumed"
  | "policy-deleted"
  | "policy-expired"
  | "jit-requested"
  | "jit-granted"
  | "jit-approved"
  | "jit-denied"
  | "jit-extended"
  | "jit-revoked"
  | "jit-expired"
  | "data-acl-published"
  | "data-acl-deleted"
  | "data-freeze-published"
  | "data-freeze-deleted"
  | "data-bucket-registered"
  | "data-bucket-updated"
  | "data-bucket-deleted"
  | "idp-synced"
  | "idp-policy-compiled"
  | "idp-posture-action"
  | "idp-cae-action"
  | "idp-pim-action"
  | "idp-key-rotation-required"
  | "siem-exported"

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

/** `GET /control-events`: an action in the record across realms, and the realm it was taken in. */
export interface ApiRealmControlEvent extends ApiControlEvent {
  realmId: string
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
  gateway: boolean
  exit: boolean
  /** An observer: a member that runs `conflux observe`, no anchor and no overlay address. */
  observer: boolean
  /** Commissioned as a PQC RAID data node (`dataNode: true` hint in manifest). */
  dataNode: boolean
  /** Commissioned as a Defence sensor / active-defence node. */
  defense?: boolean
  /** Optional site / failure-domain display label for a data node. */
  dataZone: string | null
  /** Optional read-only S3 gateway listen hint (never credentials). */
  dataS3Endpoint: string | null
  /** Optional storage quota hint (e.g. `500GiB`). */
  dataMaxSize?: string | null
  /** Deterministically derived VeilNet overlay IPv6 address. */
  overlayIpv6?: string | null
  /** Whether sealed S3 SigV4 credentials are saved for this node. */
  hasSavedS3Credentials?: boolean
  /** Non-secret AccessKeyID of the saved S3 credentials, if any. */
  dataS3AccessKeyId?: string | null
  fallback: NodeFallback | null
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
  /** Who answers for it: the commissioner, until a manager hands it on. */
  owner: { subject: string; username: string | null }
}

/** `PATCH /realms/:id/nodes/:id`: transfer ownership, genesis fallback, or storage node labels/hint. Manager. */
export interface UpdateNodeBody {
  owner?: string
  fallback?: NodeFallback
  dataZone?: string | null
  dataS3Endpoint?: string | null
  dataMaxSize?: string | null
}

/**
 * One page of a record, newest first (`?from&to&limit&cursor`): its rows, and
 * the cursor for the next page, or null at the end. The cursor goes back as it
 * came, unread.
 */
export interface ApiPage<T> {
  items: T[]
  next: string | null
}

export interface ApiRenewal {
  id: string
  at: string
  outcome: string
  reason: string | null
  sourceAddr: string | null
  presentedAnchorId: string | null
}

/**
 * One attempt in an overlay realm's record, and whose: each node's latest and
 * the latest refusal in its last day (`GET /realms/:id/renewals`), and a page
 * of the whole record, or one node's (`GET /realms/:id/renewals/history`).
 */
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
  /** Forward-only gateway mode (member nodes only). */
  gateway?: boolean
  /** Internet exit hint (member gateway nodes only; requires `gateway`). */
  exit?: boolean
  /** An observer: no anchor, no overlay address, flows on (member nodes only). */
  observer?: boolean
  /** PQC RAID data-node hint (genesis, member, or gateway; refused on observers). */
  dataNode?: boolean
  /** Defence sensor / active-defence role flag (refused on observers). */
  defense?: boolean
  /** Optional site / failure-domain display label (requires `dataNode: true`). */
  dataZone?: string
  /** Optional read-only S3 gateway listen hint (requires `dataNode: true`). */
  dataS3Endpoint?: string
  /** Stream-fallback listener settings (genesis nodes only). */
  fallback?: NodeFallback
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

/** One of a realm's largest flows, from the member that reported it; bytes both ways. */
export interface ApiRealmFlow {
  node: string
  nodeName: string | null
  peer: string
  peerName: string | null
  transport: string
  source: string
  destination: string
  port: string | null
  bytes: number
  /**
   * The AnchorID of the end that opened it: the member where it was the
   * client, its peer where it served it; null where no report says.
   */
  client: string | null
}

/**
 * `GET /realms/:id/flows?window&top`, auditor and above: the realm's largest
 * flows across its members, a flow between two members counted once.
 */
export interface ApiRealmFlows {
  prometheus: "ok" | "down" | "none"
  window: string
  flows?: ApiRealmFlow[]
}

/** `GET /realms/:id/telemetry/hour`: a realm's last hour, summed across its nodes. */
export interface ApiRealmHour {
  prometheus: "ok" | "down" | "none"
  start?: number
  end?: number
  connections?: [number, number][]
  relay?: [number, number][]
}

/**
 * `GET /realms/:id/telemetry/series?range=`: each node's connections over the
 * range, by node id. A node that exported nothing over it has no entry.
 */
export interface ApiRealmSeries {
  prometheus: "ok" | "down" | "none"
  range: string
  nodes?: Record<string, [number, number][]>
}

/**
 * The PQC inventory: the key exchanges conflux's observer saw, one row per service
 * pair (an application and the service it reached), judged by the API. The
 * console shows the API's risk and never works one out itself.
 */
export type InventoryRisk = "critical" | "high" | "medium" | "safe" | "unassessed" | "none"
/**
 * Who must change for a pair at risk: the server refused, the client never
 * offered, nobody, for a protocol that cannot be upgraded and is replaced
 * (WireGuard), or it cannot be told.
 */
export type InventoryBlocker = "server" | "client" | "replace" | "unclear"
export type InventoryWindow = "24h" | "7d" | "30d" | "90d"
/** `interfaces`: the machine's own network; `overlay`: between managed machines. */
export type InventorySource = "interfaces" | "overlay" | "all"
/** Which groups pass: NIST/OMB takes ML-KEM-768 hybrids, CNSA 2.0 wants ML-KEM-1024. */
export type InventoryPolicy = "nist" | "cnsa"

/**
 * Why a verdict, as a stable code (`api/src/inventory/inventory.risk.ts`):
 * what a readiness report numbers its findings by. The console shows the
 * words beside it (`riskReason`), never works one out.
 */
export type RiskCode =
  | "null-cipher"
  | "legacy-tls"
  | "rsa-key-transport"
  | "no-forward-secrecy"
  | "anonymous"
  | "ssh-sha1"
  | "classical"
  | "endpoint-classical"
  | "not-nist"
  | "below-cnsa"
  | "classical-signature"
  | "pqc-signature"
  | "hybrid"
  | "pqc"
  | "resumed"
  | "not-observed"
  | "unreadable"
  | "none"

/** One service pair, as `GET /realms/:id/inventory` lists it. */
export interface ApiInventoryService {
  /** Stable across windows: a hash of source, server, port, transport, protocol and application. */
  id: string
  /** The name the flow reached it by, if seen; its address otherwise. */
  server: string
  port: number
  transport: string
  /** anchor's word for it: tls, quic, ssh, dtls, ikev2, openvpn, wireguard, dns… */
  protocol: string | null
  tlsVersion: string | null
  /** The process that opened the flow. */
  application: string | null
  /** The application protocol anchor named: postgres, modbus, mssql…; null where it named none. */
  appProtocol: string | null
  source: "interfaces" | "overlay"
  risk: InventoryRisk
  riskCode: RiskCode
  /** The risk in a few words: "TLS 1.1", "Classical key exchange: harvest now, decrypt later". */
  riskReason: string
  /** anchor's verdict: pqc, hybrid, classical, none (no cryptographic protocol), resumed, unknown. */
  keyExchange: string
  group: string | null
  /** For a pair at critical or high risk only. */
  blocker: InventoryBlocker | null
  /** A client-blocked pair whose server was seen quantum-safe with another application or machine. */
  serverReady: boolean
  machines: number
  flows: number
  firstSeen: string
  lastSeen: string
}

/** A pair whose standing changed in the window, or that went quiet. */
export interface ApiInventoryChange {
  id: string
  server: string
  port: number
  application: string | null
  at: string
}

/** `GET /realms/:id/inventory?window&source&policy`: auditor and up. */
export interface ApiInventory {
  window: InventoryWindow
  source: InventorySource
  policy: InventoryPolicy
  coverage: {
    /** Active nodes in the realm. */
    machines: number
    /** Of them, commissioned to observe (`flows`). */
    observing: number
    /** Of them, with a record in the window. */
    reporting: number
    lastRecordAt: string | null
  }
  summary: {
    pairs: number
    safe: number
    critical: number
    high: number
    medium: number
    unassessed: number
    /** Pairs that carry no cryptographic protocol: neither at risk nor quantum-safe. */
    none: number
    blockedByServer: number
    blockedByClient: number
    /** At critical or high risk on a protocol that cannot be upgraded: replaced, not changed. */
    blockedByProtocol: number
    /** At critical or high risk, neither end shown to be the one behind. */
    blockedUnclear: number
    /** Blocked by the client alone, the server already quantum-safe. Over every pair, not the listed. */
    serverReady: number
  }
  /** Worst risk first, then the most recently seen; at most 1000. */
  services: ApiInventoryService[]
  /** Every pair, when `services` is cut. */
  total: number
  changes: {
    becameSafe: ApiInventoryChange[]
    regressed: ApiInventoryChange[]
    /** Last seen more than a day ago: never shown as fixed. */
    noLongerObserved: ApiInventoryChange[]
  }
  /** Per day, oldest first. */
  trend: { day: string; pairs: number; safe: number }[]
}

/** The migration plan's two phases, in the order they are done: exposed now, then harvest now, decrypt later. */
export type PlanPhase = "now" | "later"

/** What a change is: move off old TLS or RSA, offer a hybrid group, update a client, replace a tunnel, or find out. */
export type PlanChangeKind = "upgrade" | "hybrid" | "client" | "replace" | "unclear"

/** A pair as a plan step names it: its id, and what the step's line says of it. */
export type ApiPlanPair = Pick<
  ApiInventoryService,
  "id" | "server" | "port" | "transport" | "protocol" | "tlsVersion" | "application" | "appProtocol" | "keyExchange" | "group" | "serverReady"
>

/** One change in the plan, and the pairs it fixes, worst first. */
export interface ApiPlanStep {
  /** Unique in its realm: who must change, and what. */
  key: string
  kind: PlanChangeKind
  who: InventoryBlocker
  /** The server's `name:port`, or the application. */
  subject: string
  worst: "critical" | "high"
  /** Exposed now when any of its pairs is critical; else harvest now, decrypt later. */
  phase: PlanPhase
  flows: number
  /** The most nodes any one of its pairs was observed on: at least this many. */
  machines: number
  /** Only the client must change, and a server it reaches already negotiates post-quantum. */
  quickWin: boolean
  pairs: ApiPlanPair[]
}

/**
 * A date the migration is measured against, by the deployment's profile
 * (`api/src/config/deadlines.ts`): what is due, the day (UTC), as its source
 * writes it, who set it, and what it applies to.
 */
export interface ApiDeadline {
  key: string
  label: string
  at: string
  text: string
  source: string
  applies: ("tls" | "key-exchange" | "signatures" | "cnsa" | "all")[]
  policy?: "cnsa"
}

/**
 * `GET /realms/:id/inventory/plan?window&source&policy`: the migration plan,
 * worked out by the API over every pair, auditor and up. `other` is what the
 * other policy moves: the pairs quantum-safe under NIST and not under CNSA
 * 2.0, by the group NIST read (or, with none, the kind of key exchange).
 * `deadlines` are the deployment's profile's, under the policy, soonest first.
 */
export interface ApiInventoryPlan {
  window: InventoryWindow
  source: InventorySource
  policy: InventoryPolicy
  /** In the order to make them: exposed now first, then each phase by flows. */
  steps: ApiPlanStep[]
  /** Pairs at critical or high risk. */
  atRisk: number
  /** Their flows. */
  flows: number
  other: {
    policy: InventoryPolicy
    pairs: number
    groups: { group: string | null; keyExchange: string; pairs: number }[]
  }
  deadlines: ApiDeadline[]
}

/** A finding's level: the risk tiers that are at risk, and what could not be assessed. */
export type ReportSeverity = "critical" | "high" | "medium" | "informational"

/** When a finding or a step is due: now, a deadline of the profile's, or nothing to fix. */
export type ReportDue = "now" | ApiDeadline | null

/** A probed endpoint, as a report names it. */
export interface ApiReportEndpoint {
  host: string
  port: number
  serverName: string | null
  outcome: ProbeOutcome | null
  probedAt: string | null
  version: string | null
  group: string | null
  signature: string | null
  code: RiskCode | null
  /** The finding that counts it instead: a server the flows saw too. */
  alsoIn: string | null
}

/** A live certificate issued here, as a report names it. */
export interface ApiReportCertificate {
  serial: string
  commonName: string
  issuer: string
  keyAlgorithm: string
  keyClass: KeyClass
  notAfter: string
  status: CertStatus
}

/** One finding, numbered by the risk codes it holds (PQ-01 to PQ-13), in the API's words. */
export interface ApiReportFinding {
  id: string
  title: string
  severity: ReportSeverity
  /** Guardian's endpoints and certificates, whatever the realm scope. */
  guardianWide: boolean
  /** What it counts: pairs, endpoints not counted elsewhere, certificates. */
  count: number
  pairs: number
  endpoints: number
  certificates: number
  nodes: number
  realms: string[]
  who: Partial<Record<InventoryBlocker | "issuer", number>>
  owner: string
  steps: string[]
  due: ReportDue
  description: string
  significance: string
  remediation: string
  fixCheck: string
  examples: {
    realm: string
    service: string
    application: string | null
    appProtocol: string | null
    /** Its verdict's code: `unreadable` for a key exchange the observer cannot read. */
    riskCode: RiskCode
    protocol: string | null
    tlsVersion: string | null
    keyExchange: string
    group: string | null
    seenBy: string[]
    why: string
  }[]
  affected: { endpoints: ApiReportEndpoint[]; certificates: ApiReportCertificate[] }
  seeAlso: string[]
}

/** One step of the roadmap: a plan step, or guardian's own for its endpoints and certificates. */
export interface ApiReportStep extends Omit<ApiPlanStep, "key" | "kind" | "who" | "worst" | "phase"> {
  id: string
  /** Its realm, or null for guardian's own. */
  realm: string | null
  kind: PlanChangeKind | "reissue"
  who: InventoryBlocker | "issuer"
  worst: "critical" | "high" | "medium"
  phase: PlanPhase | "signatures"
  findings: string[]
  due: ReportDue
}

/**
 * `GET /realms/:id/inventory/report` and `GET /inventory/report`: the
 * readiness report, recorded under its `id` as it is read, auditor and up.
 */
export interface ApiReadinessReport {
  format: "guardian-readiness-report/1"
  id: string
  generatedAt: string
  asOf: string | null
  profile: { id: string; name: string }
  marking: string
  deployment: string
  preparedBy: { username: string; role: string | null }
  window: InventoryWindow
  source: InventorySource
  policy: InventoryPolicy
  period: { from: string; to: string }
  scope: {
    all: boolean
    realms: { id: string; name: string; cidr: string }[]
    coverage: ApiInventory["coverage"]
    endpoints: { watched: number; probed: number }
    certificates: number
    exclusions: { what: string; why: string }[]
  }
  summary: ApiInventory["summary"]
  posture: {
    level: Exclude<ReportSeverity, "informational"> | "clear"
    open: Record<ReportSeverity, number>
    cryptographic: number
    safe: number
  }
  findings: ApiReportFinding[]
  steps: ApiReportStep[]
  deadlines: ApiDeadline[]
  /** What each severity is acted on by, for the rating criteria: the soonest due of the findings it rates. */
  actBy: Record<Exclude<ReportSeverity, "informational">, ReportDue>
  other: { policy: InventoryPolicy; pairs: number }
  holding: {
    overlaySafe: number
    groups: { group: string; pairs: number }[]
    endpoints: { holding: number; probed: number }
    certificates: { pqc: number; live: number }
  }
  changes: Record<keyof ApiInventory["changes"], (ApiInventoryChange & { realm: string })[]>
  trend: ApiInventory["trend"]
  compliance: { framework: string; frameworkName: string; control: string; title: string; evidence: string[] }[]
  /** The AI agent's sections, beside the computed figures; null when no agent wrote any. */
  narrative: Omit<ApiNarrative, "realmId"> | null
  appendix: {
    nodes: (ApiInventoryMachine & { realm: string })[]
    endpoints: ApiReportEndpoint[]
    certificates: ApiReportCertificate[]
    files: { cbom: string; csv: string[] }
  }
}

/** What an AI agent adds to one computed step of a plan, which it names by its key. */
export interface ApiAgentPlanStep {
  key: string
  /** Where the agent puts it, from 1. */
  order: number
  reason: string
  owner: string | null
  /** A day, `YYYY-MM-DD`. */
  targetDate: string | null
  guidance: string
  /** https addresses. */
  sources: string[]
  /** Steps to make together share a group's name. */
  group: string | null
  /** Why it cannot be made yet. */
  blocked: string | null
}

/** `GET /realms/:id/inventory/plan/agent`'s `plan`: an AI agent's newest analysis of the realm's plan. */
export interface ApiAgentPlan {
  id: string
  realmId: string
  writtenAt: string
  /** The inventory moment it was based on. */
  basedOn: string
  window: InventoryWindow
  summary: string
  /** In the agent's order. */
  steps: ApiAgentPlanStep[]
  writtenBy: string
  /** Services that appeared, became safe, regressed or stopped being seen since `basedOn`. */
  changedSince: number
}

/** `GET …/inventory/report/narrative`'s `narrative`: an AI agent's newest sections for a readiness report. */
export interface ApiNarrative {
  id: string
  /** Null: every realm's report. */
  realmId: string | null
  writtenAt: string
  basedOn: string
  summary: string
  changes: string
  risks: string
  recommendations: string
  writtenBy: string
  changedSince: number
}

/** A machine that observed a pair, in the pair's sheet. */
export interface ApiInventoryObserver {
  nodeId: string
  name: string
  realmId: string
  flows: number
  lastSeen: string
  /** The overlay peer, for a pair seen on the overlay. */
  peer: string | null
}

/**
 * `GET /realms/:id/inventory/services/:serviceId?window&policy`: one pair with its
 * evidence. `machines` is the machines themselves here, where the list counts them.
 */
export interface ApiInventoryServiceDetail extends Omit<ApiInventoryService, "machines"> {
  /** The one sentence on who must change: "The client offered ML-KEM-768, but the server chose x25519, … The server must change." */
  why: string
  /** The latest handshake's facts, by the observer's own names. */
  evidence: Record<string, string | number | boolean | string[]>
  /** Whether the server was also seen agreeing a classical exchange; null when nothing says. */
  acceptsClassical: boolean | null
  bytesToServer: number
  bytesToClient: number
  machines: ApiInventoryObserver[]
}

/** `GET /realms/:id/inventory/machines?window`: who observes, and how it is going. */
export interface ApiInventoryMachine {
  nodeId: string
  name: string
  realmId: string
  /** Whether it was commissioned to observe. */
  flows: boolean
  /** `silent`: asked to observe, and nothing in the window. */
  state: "observing" | "not-observing" | "silent"
  lastRecordAt: string | null
  records: number
  /** The share of its pairs that are quantum-safe, 0–100; null with none. */
  safePct: number | null
}

/** One conflux build this guardian serves, as `GET /conflux` lists it. */
export interface ApiConfluxBuild {
  name: string
  os: string
  arch: string
  bytes: number
  sha256: string
}

/** Where this deployment's conflux stands, and what its updater last did. */
export interface ApiConfluxStatus {
  /** `latest`, the production release, unless `setup.sh` was told `dev-latest`; null for a local conflux. */
  channel: "latest" | "dev-latest" | null
  source: "image" | "local" | "update" | null
  tag: string | null
  commit: string | null
  publishedAt: string | null
  /** Whether it asks GitHub for a newer release. */
  updates: boolean
  checkedAt: string | null
  updatedAt: string | null
  /** The last release not taken, and why; not tried again until the channel moves. */
  refused: { tag: string; commit: string; reason: string; at: string } | null
  lastError: string | null
}

/** `GET /conflux`: any role. The builds of the live release, which machines install. */
export interface ApiConflux {
  channel: "latest" | "dev-latest" | null
  tag: string | null
  commit: string | null
  publishedAt: string | null
  /** The genesis realm id every build's anchord accepts, proven by this guardian's own signer. */
  pin: string | null
  /** Each downloads from `GET /conflux/<name>`; `GET /conflux/SHA256SUMS` lists them. */
  binaries: ApiConfluxBuild[]
  status: ApiConfluxStatus
}

/** `POST /conflux/check`: admin. */
export interface ApiConfluxCheck {
  changed: boolean
  anchordRestarted: boolean
  status: ApiConfluxStatus
}

// --- certificates (`/pki/…`), made and checked by conflux cert ---------------

export type CertProfile = "server" | "client" | "server+client"
export type CertStatus = "valid" | "expiring" | "expired" | "revoked"
export type KeyClass = "pqc" | "classical"
export type ProbeOutcome = "holds" | "fails" | "unreachable"
export type RevocationReason = "superseded" | "keyCompromise" | "affiliationChanged" | "cessationOfOperation" | "unspecified"
/** The key algorithms conflux cert makes, as `--alg` names them. */
export type KeyAlgorithm =
  | "ml-dsa-44"
  | "ml-dsa-65"
  | "ml-dsa-87"
  | "ecdsa-p256"
  | "ecdsa-p384"
  | "ecdsa-p521"
  | "rsa-2048"
  | "rsa-3072"
  | "rsa-4096"
  | "ed25519"

/** `GET /pki/toolkit`: auditor. Whether this guardian's conflux can make certificates. */
export interface ApiCertToolkit {
  available: boolean
  reason: string | null
  conflux: string | null
}

/** One CA certificate of an authority, root first. */
export interface ApiAuthorityTier {
  role: "root" | "issuing"
  subject: string
  serial: string
  algorithm: string
  keyClass: string
  signature: string
  notBefore: string
  notAfter: string
  pathLen: number | null
}

/** `GET /pki/authorities`: auditor. */
export interface ApiAuthority {
  id: string
  name: string
  slug: string
  organization: string | null
  purpose: string | null
  intermediate: boolean
  /** The CA that signs what it issues. */
  issuer: string
  tiers: ApiAuthorityTier[]
  pqcThroughout: boolean
  leafDays: number
  crlDays: number
  crl: { number: number; publishedAt: string; nextUpdate: string; revoked: number; url: string; rootUrl: string | null }
  counts: { issued: number; valid: number; revoked: number; expired: number }
  createdAt: string
  createdBy: string
}

export interface ApiEndpointRef {
  id: string
  host: string
  port: number
  serverName: string | null
}

/** `GET /pki/certificates`: auditor. */
export interface ApiCertificate {
  serial: string
  authorityId: string
  issuer: string
  commonName: string
  subject: string
  names: string[]
  profile: CertProfile
  keyAlgorithm: string
  keyClass: KeyClass
  signature: string
  authentication: KeyClass
  notBefore: string
  notAfter: string
  status: CertStatus
  revokedAt: string | null
  revocationReason: string | null
  keyOrigin: "request" | "generated"
  issuedAt: string
  issuedBy: string
  replaces: string | null
  replacedBy: string | null
  servedOn: ApiEndpointRef[]
  /** Whether the caller may renew or revoke it: an admin any; anyone else only one they issued from an authority they made. */
  mayChange: boolean
}

export interface ApiPkiEvent {
  id: string
  at: string
  actor: string | null
  action: string
  outcome: "done" | "failed"
  authorityId: string | null
  serial: string | null
  details: Record<string, unknown>
  message: string | null
  sourceAddr: string | null
}

/** What a probe saw. */
export interface ApiProbeReport {
  peer?: string
  version?: string
  cipher?: string
  group?: string
  groupClass?: string
  signature?: string
  signatureClass?: string
  presentedClass?: string
  chainValid?: boolean
  authentication?: string
  /** Only where the chain verified to an authority here. */
  leafSerial?: string
  /**
   * The certificate served, dated and named whether or not its chain verified
   * (RFC 3339 UTC; the issuer as a DN). Absent from a probe by a conflux before 1.1.0.
   */
  leafNotBefore?: string
  leafNotAfter?: string
  leafIssuer?: string
  problem?: string
}

/** `GET /pki/endpoints`: auditor. */
export interface ApiEndpoint extends ApiEndpointRef {
  origin: "operator" | "issued"
  addedAt: string
  addedBy: string
  probedAt: string | null
  outcome: ProbeOutcome | null
  report: ApiProbeReport | null
  served: { serial: string; commonName: string } | null
}

/** `GET /pki/certificates/:serial`: auditor. */
export interface ApiCertificateDetail extends ApiCertificate {
  sha256: string
  spkiSha256: string
  keyUsage: string[]
  extKeyUsage: string[]
  crlUrls: string[]
  sourceAddr: string | null
  verification: {
    at: string
    valid: boolean
    problem: string | null
    name: string | null
    purpose: string
    authentication: KeyClass | null
    chain: { subject: string; serial: string; algorithm: string; signature: string; notAfter: string; root: boolean }[]
    revocation: { subject: string; status: string; crlNumber: string | null }[]
  } | null
  endpoints: ApiEndpoint[]
  events: ApiPkiEvent[]
}

/** `POST /pki/certificates` and `…/renew`: manager. A key made here comes back once, as PKCS#12. */
export interface ApiIssued {
  certificate: ApiCertificate
  pkcs12: string | null
  watching: ApiEndpointRef | null
}

/** `POST /pki/requests`: manager. What a signing request asks for. */
export interface ApiCertRequest {
  subject: string
  commonName: string
  key: { algorithm: string; class: KeyClass }
  names: string[]
  verifies: boolean
  problem: string | null
}

/** `GET /audit/sign-ins`: one of Keycloak's events -- a sign-in, a failure, a logout. */
export interface ApiSignIn {
  id: string
  at: string
  /** Keycloak's own name: `LOGIN`, `LOGIN_ERROR`, `LOGOUT`, … */
  type: string
  username: string | null
  userId: string | null
  client: string | null
  ipAddress: string | null
  /** Keycloak's word for a failure: `invalid_user_credentials`, `user_temporarily_disabled`, … */
  error: string | null
  details: Record<string, string>
}

/** `GET /audit/keycloak-changes`: a change made through Keycloak's admin API, here or in its own console. */
export interface ApiKeycloakChange {
  id: string
  at: string
  /** `CREATE`, `UPDATE`, `DELETE`, `ACTION`. */
  operation: string
  resourceType: string | null
  resourcePath: string | null
  /** Who made it, by the username Keycloak last recorded for them. */
  actor: string | null
  actorId: string | null
  ipAddress: string | null
  error: string | null
}

/** `GET /audit/keycloak`: how far Keycloak's records reach here, and how the last read went. */
export interface ApiKeycloakRecords {
  configured: boolean
  syncedAt: string | null
  error: string | null
  failedAt: string | null
  signIns: { oldest: string | null; newest: string | null }
  changes: { oldest: string | null; newest: string | null }
}

/** One requirement guardian holds evidence for, in a framework of the catalogue. */
export interface ApiCatalogueControl {
  /** The framework's own identifier: `CC6.1`, `5.15`, `AC-2(4)`. */
  id: string
  /** In guardian's own words; the framework's text is the framework's. */
  title: string
  coverage: "evidence" | "partial"
  evidence: string[]
  tests: string[]
  /** Known gaps by number. */
  gaps: number[]
  note?: string
  /** From its tests' latest run: the worst of them, or untested when it has none. */
  status: "passing" | "attention" | "failing" | "untested"
}

/** `GET /audit/catalogue`: what guardian can evidence, framework by framework. */
export interface ApiCatalogue {
  version: string
  frameworks: {
    id: "soc2" | "iso27001" | "cps234" | "cps230" | "ism" | "nist-800-53"
    name: string
    edition: string
    controls: ApiCatalogueControl[]
    /** The framework's other requirements, which are the deployer's own evidence. */
    outside: string[]
  }[]
  evidence: { id: string; name: string; kind: "snapshot" | "log" | "document"; description: string }[]
  tests: { id: string; title: string; area: "discover" | "protect" | "manage" }[]
  gaps: { number: number; title: string; status: "open" | "accepted" | "by design" | "closed"; against: string[] }[]
}

/** `GET /audit/evidence`: one item guardian can hand an auditor. */
export interface ApiEvidenceItem {
  id: string
  name: string
  kind: "snapshot" | "log" | "document"
  description: string
  /** False for an item this version of guardian does not make. */
  available: boolean
}

/**
 * `GET /audit/audits/:id/evidence`: an item the audit's frameworks call on, as
 * the catalogue names it. Whether this guardian makes it is the deployment's,
 * and not the audit's to say.
 */
export type ApiAuditEvidenceItem = Omit<ApiEvidenceItem, "available">

/** `GET /audit/packs`: one evidence pack built, from the record. */
export interface ApiPack {
  id: string
  status: "building" | "complete" | "aborted"
  builtBy: string
  sourceAddr: string | null
  startedAt: string
  finishedAt: string | null
  period: { from: string | null; to: string | null }
  frameworks: string[]
  realms: string[]
  signatures: { algorithm: string; keyId: string }[]
  error: string | null
}

/** `GET /audit/signing-keys`: a key packs are signed with, its id the SPKI SHA-256. */
export interface ApiSigningKey {
  id: string
  algorithm: "ES384" | "ML-DSA-87"
  publicPem: string
  createdAt: string
  retiredAt: string | null
}

/** `GET /audit/reviews`: one access review, and how far it has got. */
export interface ApiReview {
  id: string
  title: string
  status: "open" | "closed"
  period: { from: string | null; to: string | null }
  startedBy: string
  startedAt: string
  closedBy: string | null
  closedAt: string | null
  /** Closed by the admin who started it, there being no other. */
  noIndependentReviewer: boolean
  note: string | null
  items: number
  decided: number
}

/** One account in a review, as it stood when the review began, and its decision. */
export interface ApiReviewItem {
  accountId: string
  username: string
  role: ApiAccount["role"]
  enabled: boolean
  pending: string[]
  federated: boolean
  protected: string | null
  machines: number
  certificates: number
  accessChanges: number
  lastSignInAt: string | null
  decision: "keep" | "change" | "remove" | null
  decidedBy: string | null
  decidedAt: string | null
  note: string | null
}

/** `GET /audit/reviews/:id`. */
export interface ApiReviewDetail extends ApiReview {
  rows: ApiReviewItem[]
}

/** `GET /audit/tests`: one of guardian's tests of its own records, as it last ran. */
export interface ApiAuditTest {
  id: string
  title: string
  area: "discover" | "protect" | "manage"
  status: "passing" | "attention" | "failing" | null
  /** When it came to be in this status. */
  since: string | null
  checkedAt: string | null
  /** When the next scheduled run falls; null before the API's schedule has started. */
  nextRunAt: string | null
  /** How far apart the scheduled runs are, in seconds. */
  everySeconds: number
  total: number
  found: number
  owner: string | null
  deadlineDays: number | null
  overdue: boolean
}

/** `GET /audit/tests/:id`: what it found, and every change of status. */
export interface ApiAuditTestDetail extends ApiAuditTest {
  items: { label: string; detail: string }[]
  history: { at: string; status: "passing" | "attention" | "failing"; total: number; found: number }[]
}

/** An audit an outside auditor works in. */
export interface ApiAudit {
  id: string
  name: string
  frameworks: string[]
  period: { from: string; to: string }
  status: "open" | "closed"
  createdBy: string
  createdAt: string
  closedBy: string | null
  closedAt: string | null
}

/** A request an auditor raised in an audit, and its conversation. */
export interface ApiAuditRequest {
  id: string
  title: string
  body: string
  raisedBy: string
  raisedAt: string
  status: "open" | "answered" | "accepted" | "rejected"
  answer: string | null
  /** The evidence items the answer points at. */
  evidence: string[]
  answeredBy: string | null
  answeredAt: string | null
  decidedBy: string | null
  decidedAt: string | null
  comments: { at: string; author: string; body: string }[]
}

/**
 * `GET /audit/audits`, and `POST /audit/audits`'s answer: an audit with who is
 * admitted now, how many were removed, and its requests counted by status.
 */
export interface ApiAuditSummary extends ApiAudit {
  /** The current members' usernames, in the order they were admitted. */
  admitted: string[]
  removed: number
  requestCounts: Record<ApiAuditRequest["status"], number>
}

/** `GET /audit/audits/:id`. */
export interface ApiAuditDetail extends ApiAudit {
  members: { subject: string; username: string; addedBy: string; addedAt: string; removedBy: string | null; removedAt: string | null }[]
  requests: ApiAuditRequest[]
}

/** `GET /realms/:id/members`: one sub-realm member. */
export interface ApiRealmMember {
  id: string
  realmId: string
  subject: string
  username: string
  access: "viewer" | "operator"
  addedBy: string
  addedAt: string
}

export interface ProvisionScopedAccountBody {
  username: string
  firstName: string
  lastName: string
  email?: string
  access?: "viewer" | "operator"
}

export interface ApiProvisionedScopedAccount {
  member: ApiRealmMember
  temporaryPassword: string
}

/** `GET /service-accounts`: one MCP / automation service account, matching `ServiceAccountView`. */
export interface ApiServiceAccount {
  id: string
  name: string
  description: string
  clientId: string
  subject: string
  scopes: ServiceAccountScope[]
  realmScope: RealmScope
  realmIds: string[]
  enabled: boolean
  expired: boolean
  revoked: boolean
  expiresAt: string
  lastUsedAt: string | null
  createdBy: string
  createdAt: string
  updatedAt: string
  revokedBy: string | null
  revokedAt: string | null
}

/** `GET /service-accounts`: response envelope matching `ServiceAccountsListView`. */
export interface ApiServiceAccountsList {
  mcpUrl: string
  tokenUrl: string
  availableScopes: readonly ServiceAccountScope[]
  catalogue: ResourceCatalogueEntry[]
  serviceAccounts: ApiServiceAccount[]
}

export type ApiServiceAccountAction =
  | "created"
  | "updated"
  | "secret-rotated"
  | "disabled"
  | "enabled"
  | "revoked"
  | "linked"
  | "unlinked"

/** `GET /service-accounts/events`: one service account lifecycle event, matching `ServiceAccountEventView`. */
export interface ApiServiceAccountEvent {
  id: string
  at: string
  actor: string
  serviceAccountId: string | null
  clientId: string
  name: string
  action: ApiServiceAccountAction
  outcome: "pending" | "done" | "failed"
  detail: Record<string, unknown> | null
  error: string | null
  sourceAddr: string | null
}

export interface CreateServiceAccountBody {
  name: string
  description?: string
  scopes: ServiceAccountScope[]
  realmScope: RealmScope
  realmIds?: string[]
  expiresInDays: number
}

export interface UpdateServiceAccountBody {
  description?: string
  scopes?: ServiceAccountScope[]
  realmScope?: RealmScope
  realmIds?: string[]
  enabled?: boolean
  expiresInDays?: number
}

export interface ApiCreatedServiceAccount {
  serviceAccount: ApiServiceAccount
  clientSecret: string
  mcpUrl: string
  tokenUrl: string
}

export interface ApiRotatedServiceAccount {
  id: string
  clientId: string
  clientSecret: string
}

/** `POST /agent/oauth/preview`: what the approval page asks its owner to approve, matching `LinkPreview`. */
export interface ApiLinkPreview {
  agent: {
    name: string
    clientId: string
    ownerName: string
    scopes: ServiceAccountScope[]
    realmScope: RealmScope
    realmIds: string[]
  }
  /** Claude, ChatGPT, a desktop client, or the return address's host. */
  client: string
  redirectUri: string
}

/** The same, when the client's request is malformed: said, then sent back (`LinkRefusal`). */
export interface ApiLinkRefusal {
  error: "invalid_request" | "unsupported_response_type" | "invalid_target"
  errorDescription: string
  redirectTo: string
}

/** An AI client's authorization request, as `/oauth/authorize` carries it (`AuthorizeDto`). */
export interface ApiAuthorizeRequest {
  response_type: string
  client_id: string
  redirect_uri: string
  code_challenge?: string
  code_challenge_method?: string
  resource?: string
  scope?: string
  state?: string
}

// ── Findings and the person's AI agent ────────────────────────────────────

export type FindingSeverity = "critical" | "high" | "medium" | "low" | "info"
export type FindingCategory =
  | "scanning"
  | "lateral-movement"
  | "command-and-control"
  | "exfiltration"
  | "credential-access"
  | "unusual-cryptography"
  | "policy"
  | "other"
export type FindingConfidence = "low" | "medium" | "high"
export type FindingStatus = "open" | "acknowledged" | "not-a-threat" | "resolved"

/** What a finding suggests a person do, matching `SuggestedAction`. */
export interface ApiSuggestedAction {
  kind: "block_node" | "unblock_node" | "revoke_node" | "inspect_host" | "rotate_credentials" | "contact_owner" | "other"
  nodeId: string | null
  reason: string
  done: { by: string; at: string } | null
}

/** A query the console can run again, as the agent ran it (`SavedQuery`). */
export interface ApiSavedQuery {
  tool: "search_flow_records" | "summarize_flow_records" | "compare_flow_windows"
  arguments: Record<string, unknown>
  label: string | null
}

/** `GET /findings`: one finding, matching `FindingView`. */
export interface ApiFinding {
  id: string
  realmId: string
  key: string | null
  title: string
  summary: string
  severity: FindingSeverity
  category: FindingCategory
  confidence: FindingConfidence
  status: FindingStatus
  statusBy: "agent" | "person"
  nodeIds: string[]
  actions: ApiSuggestedAction[]
  queries: ApiSavedQuery[]
  reportedBy: string
  previousId: string | null
  firstSeen: string
  lastSeen: string
  createdAt: string
  updatedAt: string
  acknowledgedAt: string | null
  evidenceCount: number
}

export interface ApiFindingEvent {
  at: string
  actor: "agent" | "person"
  actorName: string
  action: "reported" | "added" | "seen-again" | "reopened" | "updated" | "status" | "action-done"
  details: Record<string, unknown>
}

/**
 * A record as the store answers it (a flow's, a probe summary's or a
 * refusal's): the fields asked for, `id` and `endTime` always.
 */
export type ApiFlowRecord = Record<string, unknown> & { id: string; endTime: string }

/** `GET /realms/:realmId/findings/:id`, matching `FindingDetail`. */
export interface ApiFindingDetail extends ApiFinding {
  /** Null without `flow-records:read`. */
  evidence: { recordId: number; record: ApiFlowRecord; addedAt: string }[] | null
  /** Its latest entries (at most 500), oldest of them first. */
  timeline: ApiFindingEvent[]
  /** How many entries its timeline has, those not answered included. */
  timelineTotal: number
}

export type ApiSeverityCounts = Record<FindingSeverity, number>

/** `GET /findings/summary`, matching `FindingSummary`. */
export interface ApiFindingSummary {
  from: string
  days: number
  open: ApiSeverityCounts
  openByCategory: Partial<Record<FindingCategory, number>>
  perDay: ApiSeverityCounts[]
  newLastWeek: number
  closedByAgentLastWeek: number
  acknowledgeMedianMinutes: number | null
}

/** What a search or a summary reads (`KINDS`): flow records, probe summaries or refusals. */
export type ApiRecordKind = "flows" | "probes" | "refusals"

/** `POST /realms/:realmId/flow-records/search`, matching `FlowPage`. */
export interface ApiFlowPage {
  /** What the records are: a probe summary's and a refusal's fields are their own (`PROBE_FIELDS`, `REFUSAL_FIELDS`). */
  kind: ApiRecordKind
  records: ApiFlowRecord[]
  next: string | null
  /** Record fields whose words a remote party or a host's user chose (`UNTRUSTED_FIELDS`, and each kind's). */
  untrusted: string[]
}

/** A summary's group of flows, matching `FlowGroup`. */
export interface ApiFlowGroup {
  key: Record<string, string | number | null>
  flows: number
  records: number
  bytesToServer: number
  bytesToClient: number
  servers: number
  firstSeen: string
  lastSeen: string
}

/** A summary's group of probe summaries, matching `ProbeGroupTotals`. */
export interface ApiProbeGroup {
  key: Record<string, string | number | null>
  records: number
  /** Probes folded in, and of them those refused and unanswered. */
  probes: number
  refused: number
  unanswered: number
  /** The most addresses and ports one record's probes reached. */
  targetAddresses: number
  targetPorts: number | null
  firstSeen: string
  lastSeen: string
}

/** A summary's group of refusals, matching `RefusalGroupTotals`. */
export interface ApiRefusalGroup {
  key: Record<string, string | number | null>
  records: number
  /** What was turned away, all told. */
  refusals: number
  firstSeen: string
  lastSeen: string
}

/** `POST …/flow-records/summarize` and `…/compare`, matching `FlowSummary`. */
export type ApiFlowSummary = {
  truncated: boolean
  /** Group keys whose words a remote party or a host's user chose (`UNTRUSTED_GROUPS`, and each kind's). */
  untrusted: string[]
} & (
  | { kind: "flows"; groups: ApiFlowGroup[] }
  | { kind: "probes"; groups: ApiProbeGroup[] }
  | { kind: "refusals"; groups: ApiRefusalGroup[] }
)

/** `GET /realms/:realmId/flow-records/coverage`, matching `Coverage`. */
export interface ApiFlowCoverage {
  summary: { nodes: number; observing: number; silent: number; off: number }
  nodes: {
    nodeId: string
    name: string
    role: string
    flows: boolean
    state: "observing" | "silent" | "off"
    lastRecordAt: string | null
    recordsLastHour: number
    /** Packet copies its capture lost in the last hour, which no record shows; null where it exported none or no metrics store answered. */
    captureLostLastHour: number | null
    /** Whether its newest record says how the flow went: an anchor that does also sends probe summaries and refusals. Null with no record. */
    outcomes: boolean | null
    /** When its last probe summary ended; null with none kept. */
    lastProbeAt: string | null
    /** When its last refusal record ended; null with none kept. */
    lastRefusalAt: string | null
  }[]
  /** The metrics store the losses come from: where not `ok`, a null loss is unknown, not none. */
  prometheus: "ok" | "down" | "none"
}

export type AgentTask = "hunt" | "quantum-safety"

/** `GET /agent/account`: the person's own agent, matching `AgentAccountView`. */
export interface ApiAgentAccount {
  account: ApiServiceAccount | null
  tasks: Record<AgentTask, boolean>
  blockNodes: boolean
  /**
   * Guardian, not an admin, disabled the account when its last task went off:
   * the next task turned on enables it again. False for one an admin disabled,
   * and with no live account.
   */
  pausedByTasks: boolean
  redirectUris: string[]
  /** An admin set the account's end on Service accounts: turning a task on never renews it. */
  expiryByAdmin: boolean
  /** What its owner or an admin took off the agent: no task turned on gives it back. Empty with no live account. */
  withheld: string[]
  /** What its owner may give it: the service-account privileges their role holds. */
  mayHold: ServiceAccountScope[]
}

/** `GET /agents`: one person's agent, for those who read every service account, matching `AgentSummary`. */
export interface ApiAgentSummary {
  owner: string
  ownerName: string
  account: ApiServiceAccount | null
  blockNodes: boolean
  tasks: ApiAgentTask[]
}

/** `POST /agent/tasks/:task/on`: the same, with the secret when this turn made the account. */
export interface ApiAgentAccountChange extends ApiAgentAccount {
  clientSecret?: string
}

/** `POST /agent/check-ins`: one run of a task, matching `RunView`. */
export interface ApiAgentRun {
  id: string
  task: AgentTask
  at: string
  from: string
  to: string
  realms: string[]
  recordsExamined: number
  findingsWritten: number
  summary: string
  accountName: string
  gapBefore?: boolean
}

/** `GET /agent/runs/last`: where the next run of a task starts, matching `NextRun`; null with no agent or no realm covered. */
export interface ApiAgentNextRun {
  task: AgentTask
  /** The earliest of where each covered realm's latest checked-in span ended, and one cadence back for a realm never named in one. */
  from: string
  /** The realm furthest behind: the realm checked in longest ago (a realm never named first); the realm asked for, for a run of one. */
  behind: string
  /** That realm's last check-in; null while it was never named in one. */
  run: ApiAgentRun | null
}

/** `GET /agent/tasks`: each task's schedule and check-in state, matching `TaskState`. */
export interface ApiAgentTask {
  task: AgentTask
  enabled: boolean
  cadenceMinutes: number
  lastCheckIn: ApiAgentRun | null
  state: "never" | "on-time" | "overdue"
  /** Twice the cadence after the earliest of when each covered realm was last checked in (a realm never named, when it was made); null before the first, and while the task is off. */
  dueBy: string | null
  /** The realm furthest behind, as `GET /agent/runs/last` names it: the realm checked in longest ago (a realm never named first); null while the task is off or never ran. */
  behind: string | null
}

/** `GET /agent/account/links`: an AI client linked by OAuth, matching `LinkView`. */
export interface ApiAgentLink {
  id: string
  client: string
  redirectUri: string
  createdAt: string
  usedAt: string
}

/* -------------------------------------------------------------------------- */
/* Policies, Active Defense, Rule Simulator & Offline JIT (PR 3)              */
/* -------------------------------------------------------------------------- */

export type ApiPolicyKind =
  | "rules"
  | "rate-limit"
  | "residency"
  | "canary"
  | "tarpit"
  | "mirage"
  | "freeze-egress"
  | "redirect"
  | "crypto-gate"
  | "dns"

export type ApiPolicyStatus = "active" | "paused" | "expired" | "deleted"

export interface ApiRuleSpec {
  id: string
  name?: string
  enabled?: boolean
  action: "allow" | "deny"
  peerKind: "any" | "id" | "realm" | "taint"
  peerId?: string
  realmId?: string
  taint?: string
  taintRedacted?: boolean
  dstKind: "any" | "self" | "prefix"
  dstPrefix?: string
  proto: number
  portMin: number
  portMax: number
  priority: number
}

export interface ApiPolicy {
  id: string
  realmId: string
  kind: ApiPolicyKind
  name: string
  targetKey: string
  targetNodeId: string | null
  spec: Record<string, unknown>
  status: ApiPolicyStatus
  notAfter: string | null
  publishedAt: string | null
  reached: number | null
  taintsRedacted: boolean
  sourceIdpRuleId: string | null
  idpProvenance: IdpPolicyProvenance[]
  createdBy: string
  createdAt: string
  updatedBy: string
  updatedAt: string
  deletedAt: string | null
}

export interface ApiCreatePolicyBody {
  kind: ApiPolicyKind
  name: string
  targetNodeId?: string | null
  spec: Record<string, unknown>
  notAfter?: string | null
}

export interface ApiUpdatePolicyBody {
  name?: string
  spec?: Record<string, unknown>
  status?: "active" | "paused"
  notAfter?: string | null
}

export interface ApiSimulateRulesBody {
  targetNodeId?: string | null
  sourceKind: "any" | "id" | "realm" | "taint"
  sourceValue?: string
  dstIp: string
  proto: number
  port: number
}

export interface ApiSimulationTraceEntry {
  ruleId: string
  name: string | null
  priority: number
  action: "allow" | "deny"
  matched: boolean
  reason: string
}

export interface ApiShadowedRule {
  ruleId: string
  shadowedByRuleId: string
  reason: string
}

export interface ApiSimulationResult {
  verdict: "allow" | "deny"
  matchedRuleId: string | null
  matchedRuleName: string | null
  reason: string
  trace: ApiSimulationTraceEntry[]
  shadowedRules: ApiShadowedRule[]
}

export type ApiJitGrantStatus = "pending" | "active" | "denied" | "revoked" | "expired"

export interface ApiJitGrant {
  id: string
  realmId: string
  grantId: string
  scopeKind: "network" | "data"
  status: ApiJitGrantStatus
  requesterSubject: string
  requesterUsername: string | null
  approverSubject: string | null
  approverUsername: string | null
  approvedAt: string | null
  externalTicketId: string | null
  reason: string
  targetNodeId: string | null
  targetAnchorId: string
  clientNodeId: string | null
  clientAnchorId: string
  dstCidr: string | null
  proto: string | null
  portStart: number | null
  portEnd: number | null
  notBefore: string
  notAfter: string
  reached: number | null
  revokedBySubject: string | null
  revokedByUsername: string | null
  revokedAt: string | null
  revokeReason: string | null
  createdAt: string
  updatedAt: string
}

export interface ApiRequestJitBody {
  targetNodeId: string
  clientNodeId: string
  dstCidr?: string | null
  proto?: string | null
  portStart?: number | null
  portEnd?: number | null
  notBefore?: string | null
  notAfter: string
  reason: string
  externalTicketId?: string | null
}

export interface ApiRevokeJitResult extends ApiJitGrant {
  flowsKilled: number
  killFlowsError: string | null
}

