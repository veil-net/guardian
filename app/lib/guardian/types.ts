/**
 * The shapes the console renders.
 *
 * Two different things are called a realm here, and they are always written
 * out in full:
 *
 * | Term             | What it is                                                     |
 * |------------------|----------------------------------------------------------------|
 * | Keycloak realm   | `guardian` — where people sign in and the four roles live      |
 * | overlay realm    | a root key and the credentials it signs; what separates fleets |
 *
 * Everything below that says `realm` without a qualifier means an overlay
 * realm, matching the API's `/realms/...` paths.
 */

/**
 * The four operator roles, highest first: each includes everything below it.
 * The one ladder the console ranks by -- what the account dialogs offer, what
 * a signed-in account with none is told to ask for, what a role may do here
 * and what the fixtures let it reach -- as the API's roles guard ranks them.
 */
export const ROLE_LADDER = [
  { role: "admin", id: "guardian-admin", word: "Admin", what: "Manages realms, accounts, stack settings and compliance." },
  { role: "manager", id: "guardian-manager", word: "Manager", what: "Runs all realms or allocated sub-realms: their nodes, users, service accounts and the certificates they made." },
  { role: "auditor", id: "guardian-auditor", word: "Auditor", what: "Internal auditing, compliance evidence, discovery and read-only records." },
  { role: "user", id: "guardian-user", word: "User", what: "Sees their own nodes and downloads their manifests, with an AI agent bounded to those nodes." },
] as const

/** A role of the ladder, as the console names it. */
export type Role = (typeof ROLE_LADDER)[number]["role"]

/** The same role as Keycloak names it. */
export type RoleId = (typeof ROLE_LADDER)[number]["id"]

/** A role's height on the ladder: user 0 to admin 3, and -1 for none or one off it. */
export function roleRank(role: string | null | undefined): number {
  const i = ROLE_LADDER.findIndex((r) => r.role === role)
  return i < 0 ? -1 : ROLE_LADDER.length - 1 - i
}

/**
 * The role an auditor from outside holds, apart from the ladder: it reaches
 * the audits an admin admits its account to, and nothing else.
 */
export const EXTERNAL_AUDITOR = "guardian-external-auditor"

/** Human principal resource scope reported by `GET /auth/me`. */
export type HumanRealmScope = "all" | "specific" | "owned-nodes" | "none"

/** Manager-level realm scope stored on `account_realm_scopes`. */
export type AccountRealmScope = "all" | "specific"

/** Shared lowercase slug pattern for usernames and service account names. */
export const SLUG_ID = /^[a-z0-9][a-z0-9._-]{1,62}$/

export type PermissionAction = "read" | "write"
export type ResourceGroup = "Protect" | "Discover" | "Data" | "Manage" | "Audit" | "Stack"
export type ResourceScope = "realm" | "global"

export type ServiceAccountScope =
  | "realms:read"
  | "realms:write"
  | "nodes:read"
  | "nodes:write"
  | "node-control:read"
  | "node-control:write"
  | "realm-members:read"
  | "realm-members:write"
  | "flow-records:read"
  | "findings:read"
  | "findings:write"
  | "policies:read"
  | "policies:write"
  | "jit-grants:read"
  | "jit-grants:write"
  | "telemetry:read"
  | "inventory:read"
  | "inventory:write"
  | "endpoints:read"
  | "endpoints:write"
  | "data-nodes:read"
  | "data-nodes:write"
  | "data-audit:read"
  | "pki-authorities:read"
  | "pki-authorities:write"
  | "pki-certificates:read"
  | "pki-certificates:write"
  | "audit-logs:read"
  | "compliance:read"
  | "compliance:write"

export type Permission =
  | ServiceAccountScope
  | "accounts:read"
  | "accounts:write"
  | "service-accounts:read"
  | "service-accounts:write"
  | "idp-integrations:read"
  | "idp-integrations:write"
  | "audit-workspaces:read"
  | "audit-workspaces:write"
  | "stack:read"
  | "stack:write"

/** A service account's realm boundary; `owned-nodes` is a user's AI agent's, which sees only its owner's nodes. */
export type RealmScope = "all" | "specific" | "own-created" | "owned-nodes"

/** One resource entry from the API's authoritative RBAC resource catalogue. */
export interface ResourceCatalogueEntry {
  id: string
  label: string
  group: ResourceGroup
  description: string
  scope: ResourceScope
  privileges: readonly PermissionAction[]
  serviceAccount: readonly PermissionAction[]
  readDetail: string
  writeDetail?: string
}

/**
 * Default service-account resource catalogue matching `api/src/auth/permissions.ts`.
 * Used as fallback until `GET /service-accounts` delivers the live catalogue.
 */
export const SERVICE_ACCOUNT_RESOURCE_CATALOGUE: readonly ResourceCatalogueEntry[] = [
  {
    id: "realms",
    label: "Realms",
    group: "Protect",
    description: "Overlay realms, sub-realm hierarchy, and Conflux release catalogue.",
    scope: "realm",
    privileges: ["read", "write"],
    serviceAccount: ["read", "write"],
    readDetail: "List and inspect realms and Conflux releases within scope.",
    writeDetail: "Mint, rename, and archive sub-realms.",
  },
  {
    id: "nodes",
    label: "Nodes",
    group: "Protect",
    description: "Fleet nodes, commissioning, owners, manifests, fallback, and subnets.",
    scope: "realm",
    privileges: ["read", "write"],
    serviceAccount: ["read", "write"],
    readDetail: "List and inspect nodes within scope.",
    writeDetail: "Commission, update owners/fallback/subnets, fetch manifests, revoke, and delete nodes.",
  },
  {
    id: "node-control",
    label: "Node control",
    group: "Protect",
    description: "Peer blocks, compartment taints, and realm-scoped control events.",
    scope: "realm",
    privileges: ["read", "write"],
    serviceAccount: ["read", "write"],
    readDetail: "Read active peer blocks and realm-scoped control events.",
    writeDetail: "Block/unblock peers, inspect and move compartment taints, and issue control orders.",
  },
  {
    id: "realm-members",
    label: "Sub-realm members",
    group: "Protect",
    description: "Scoped sub-realm manager accounts and realm allocations.",
    scope: "realm",
    privileges: ["read", "write"],
    serviceAccount: ["read", "write"],
    readDetail: "List scoped accounts allocated to sub-realms.",
    writeDetail: "Provision, allocate, update, reset passwords for, and remove sub-realm members.",
  },
  {
    id: "flow-records",
    label: "Flow records",
    group: "Protect",
    description: "Every observed flow record whole: ends, owner process, PID, user and client address included.",
    scope: "realm",
    privileges: ["read"],
    serviceAccount: ["read"],
    readDetail: "Search, summarize and compare flow records, read one whole, and read observer coverage.",
  },
  {
    id: "findings",
    label: "Agent findings",
    group: "Protect",
    description: "Findings an AI agent reports from the flow records, its runs, and what people decide about them.",
    scope: "realm",
    privileges: ["read", "write"],
    serviceAccount: ["read", "write"],
    readDetail: "List findings, their evidence and timelines, and the agent's runs.",
    writeDetail: "Report and update findings and check in (an agent); acknowledge, mark not a threat and resolve (a person).",
  },
  {
    id: "policies",
    label: "Policies & active defense",
    group: "Protect",
    description:
      "Overlay L4 rules, quarantine, rate limits, residency, canaries, crypto gates, split-DNS, and TTL-bounded active defense.",
    scope: "realm",
    privileges: ["read", "write"],
    serviceAccount: ["read", "write"],
    readDetail: "List and inspect replicated overlay policies and active defense entries within scope.",
    writeDetail: "Publish, pause, update, and remove overlay policies and TTL-bounded active defense entries.",
  },
  {
    id: "jit-grants",
    label: "JIT access",
    group: "Protect",
    description: "Time-bounded just-in-time access grants for overlay network paths and data buckets.",
    scope: "realm",
    privileges: ["read", "write"],
    serviceAccount: ["read", "write"],
    readDetail: "List and inspect pending, active, and historical JIT grants.",
    writeDetail: "Request, approve, deny, publish, and revoke JIT grants.",
  },
  {
    id: "telemetry",
    label: "Telemetry & flows",
    group: "Discover",
    description: "Node health, in-band metrics, network flows, and renewals.",
    scope: "realm",
    privileges: ["read"],
    serviceAccount: ["read"],
    readDetail: "Read node health, live in-band metrics, Prometheus series, flows, and renewal history.",
  },
  {
    id: "inventory",
    label: "PQC inventory",
    group: "Discover",
    description: "Cryptographic inventory, migration plans, readiness reports, and CycloneDX CBOM.",
    scope: "realm",
    privileges: ["read", "write"],
    serviceAccount: ["read", "write"],
    readDetail: "Read cryptographic inventory, migration plans, readiness reports, CBOM, and CSV exports.",
    writeDetail: "Publish an AI agent's migration plan and readiness-report narrative beside the computed ones.",
  },
  {
    id: "endpoints",
    label: "TLS endpoints",
    group: "Discover",
    description: "Watched external TLS endpoints and on-demand probes.",
    scope: "global",
    privileges: ["read", "write"],
    serviceAccount: ["read", "write"],
    readDetail: "List watched TLS endpoints and probe results.",
    writeDetail: "Watch new endpoints, trigger probes, and stop watching.",
  },
  {
    id: "data-nodes",
    label: "Data nodes & buckets",
    group: "Data",
    description: "PQC RAID data nodes, bucket registry, access policies, and write freezes.",
    scope: "realm",
    privileges: ["read", "write"],
    serviceAccount: ["read", "write"],
    readDetail: "Inspect PQC data-node health, bucket metadata, access policies, and freeze state.",
    writeDetail:
      "Manage bucket metadata, access policies, residency pins, canaries, and anti-ransomware write freezes.",
  },
  {
    id: "data-audit",
    label: "Data audit",
    group: "Data",
    description: "Observed PQC data operations, access refusals, corruption alerts, and canary hits.",
    scope: "realm",
    privileges: ["read"],
    serviceAccount: ["read"],
    readDetail: "Search and inspect recorded data operations, refusals, corruption events, and canary hits.",
  },
  {
    id: "pki-authorities",
    label: "Authorities",
    group: "Manage",
    description: "Certificate authorities, chains, and revocation lists.",
    scope: "global",
    privileges: ["read", "write"],
    serviceAccount: ["read", "write"],
    readDetail: "Inspect PKI toolkit, certificate authorities, and download CA chains and CRLs.",
    writeDetail: "Create authorities, update defaults, publish CRLs, and revoke certificates.",
  },
  {
    id: "pki-certificates",
    label: "Certificates",
    group: "Manage",
    description: "X.509 and post-quantum certificates, CSR signing, and renewals.",
    scope: "global",
    privileges: ["read", "write"],
    serviceAccount: ["read", "write"],
    readDetail: "List, inspect, and export certificates and chains.",
    writeDetail: "Issue certificates, sign CSRs, and renew certificates.",
  },
  {
    id: "audit-logs",
    label: "Audit logs",
    group: "Audit",
    description: "Global control events, Keycloak sign-ins, and Keycloak admin changes.",
    scope: "global",
    privileges: ["read"],
    serviceAccount: ["read"],
    readDetail: "Read global control, account, PKI, and service-account events, Keycloak sign-ins, admin changes, and CSV exports.",
  },
  {
    id: "compliance",
    label: "Compliance",
    group: "Audit",
    description: "Compliance framework catalogue, automated tests, evidence packs, signing keys, and access reviews.",
    scope: "global",
    privileges: ["read", "write"],
    serviceAccount: ["read", "write"],
    readDetail: "Read compliance catalogue, test results, evidence items, packs, signing keys, and access reviews.",
    writeDetail: "Run compliance tests, configure owners/deadlines, rotate signing keys, and conduct access reviews.",
  },
] as const

export const SERVICE_ACCOUNT_SCOPES: readonly ServiceAccountScope[] = SERVICE_ACCOUNT_RESOURCE_CATALOGUE.flatMap((r) =>
  r.serviceAccount.map((a) => `${r.id}:${a}` as ServiceAccountScope)
)

/**
 * The catalogue an owner chooses their agent's privileges from, or a manager a
 * service account's: what their role holds, and what it holds already (so
 * nothing it has is hidden).
 */
export function heldCatalogue(mayHold: readonly string[], holds: readonly string[]): ResourceCatalogueEntry[] {
  const offered = (id: string, a: "read" | "write") => mayHold.includes(`${id}:${a}`) || holds.includes(`${id}:${a}`)
  return SERVICE_ACCOUNT_RESOURCE_CATALOGUE.filter((r) => offered(r.id, "read") || offered(r.id, "write")).map((r) => ({
    ...r,
    serviceAccount: r.serviceAccount.filter((a) => a === "read" || offered(r.id, a)),
  }))
}

export interface ResourceCapabilitySummary {
  id: string
  label: string
  mode: "R" | "RW"
}

/** Groups raw `<resource>:read|write` scopes by resource for scannable table/sheet display. */
export function summarizeCapabilities(
  scopes: readonly string[],
  catalogue: readonly ResourceCatalogueEntry[] = SERVICE_ACCOUNT_RESOURCE_CATALOGUE
): { items: ResourceCapabilitySummary[]; readCount: number; writeCount: number } {
  const set = new Set(scopes)
  const items: ResourceCapabilitySummary[] = []
  let readCount = 0
  let writeCount = 0
  const known = new Set<string>()
  for (const r of catalogue) {
    known.add(r.id)
    const hasW = set.has(`${r.id}:write`)
    const hasR = hasW || set.has(`${r.id}:read`)
    if (hasR) {
      readCount++
      if (hasW) writeCount++
      items.push({ id: r.id, label: r.label, mode: hasW ? "RW" : "R" })
    }
  }
  // Surface any newer catalogue resource returned by a future API even if not in fallback.
  for (const s of set) {
    const sep = s.lastIndexOf(":")
    if (sep <= 0) continue
    const id = s.slice(0, sep)
    if (known.has(id)) continue
    known.add(id)
    const hasW = set.has(`${id}:write`)
    readCount++
    if (hasW) writeCount++
    items.push({ id, label: id, mode: hasW ? "RW" : "R" })
  }
  return { items, readCount, writeCount }
}

export type IdentityMode = "standalone" | "brokered"
export type Profile = "us-dod" | "au-ism" | "uk-mod"
export type MetricsStore = "ok" | "down" | "none"

/** What `GET /guardian` and the deployment say about this stack. */
/** anchor's capability bits over a realm and its subtree, as guardian names them. */
export type Power =
  | "telemetry"
  | "block"
  | "taint"
  | "subnets"
  | "policy"
  | "data"
  | "defense"
  | "discovery"
  | "protect"
  | "dataNode"

/** Which powers a delegation grants. */
export type Powers = Record<Power, boolean>

/** Console sections gated by the guardian credential's capabilities. */
export type SectionCapability = "discovery" | "defense" | "network" | "data"

/** Whether each capability-gated section is unlocked on this guardian. */
export type SectionCapabilities = Record<SectionCapability, boolean>

/** Customer-usable subtree quota and live usage reported by `GET /guardian`. */
export interface GuardianQuotas {
  /** Finite usable capacity excluding guardian-admin node overhead (or 0 when unlimited). */
  maxNodes: number
  /** Finite sub-realm limit (or 0 when unlimited, unless pathLen === 0). */
  maxRealms: number
  nodesUnlimited?: boolean
  realmsUnlimited?: boolean
  activeNodes: number
  activeSubRealms: number
}

/** Why the API refused the mounted realm credential at its last start, or could not check it yet, in the API's words, and when. */
export interface CredentialRefusal {
  message: string
  at: string
}

export interface Deployment {
  name: string
  /** The console's host, from `appUrl`. */
  host: string
  /** `GUARDIAN_APP_URL`: where an operator's browser reaches this console. */
  appUrl: string
  /** `GUARDIAN_API_URL`: where a node reaches the API — the renewalUrl in every manifest. */
  apiUrl: string
  guardianId: string
  identityMode: IdentityMode
  profile: Profile
  /** Whether the realm credential has been ingested. */
  credential: "adopted" | "not ingested"
  /** anchord, the signer the API supervises. */
  signer: "up" | "degraded"
  /**
   * Renewal of this guardian's own delegation with Traveller: offline when the
   * credential carries no renewal pair, which is a deployment with no egress.
   */
  upstream: "online" | "offline" | "failing"
  /** Cut from the genesis tree: the delegation lapsed or the link above was severed. */
  cut: boolean
  metricsStore: MetricsStore
  /** How long a node credential is signed for, as `GET /guardian` says. */
  nodeCredentialDays: number
  /** How long a sub-realm delegation is signed for, as `GET /guardian` says. */
  delegationDays: number
  /** How long before its end a delegation is renewed, as `GET /guardian` says. */
  renewalLeadDays: number
  /** How many days the flow store keeps each record, as `GET /guardian` says. */
  recordRetentionDays: number
  /** The mounted credential the API refused at its last start, and why, as `GET /guardian` says; null when none. */
  credentialRefused: CredentialRefusal | null
  /** The mounted credential the signer has not answered for since the API started, as `GET /guardian` says; null when none. */
  credentialUnchecked: CredentialRefusal | null
  /** The signed pathLen of this guardian's own delegation. */
  pathLen: number
  /** The overlay realm this guardian's was delegated from. */
  parent: string
  /** When this guardian's own delegation lapses, if a credential is adopted. */
  credentialNotAfter: string | null
  /** When the delegation above first lapses, if sooner than its own. */
  severedAt: string | null
  lastRenewalAt: string | null
  lastRenewalError: string | null
  /** Keycloak as the browser reaches it, for the account and admin consoles. */
  keycloakUrl: string
  /** `GUARDIAN_OTLP_ENDPOINT`: where nodes export, or empty with export off. */
  otlpEndpoint: string
  /** `GUARDIAN_BIND_ADDR`: the host address caddy's 443 is published on. */
  bindAddr: string
  /** `GUARDIAN_TLS`: where caddy's certificate comes from. */
  tls: "internal" | "own" | "acme"
  /** `NODE_BASE`: the Node image the API and the console run on. */
  nodeBase: string
  /** `GUARDIAN_INGRESS`: whether browsers and nodes reach the stack directly or through a Cloudflare tunnel. */
  ingress: "direct" | "cloudflare"
  /** `GUARDIAN_CONSOLE_CONTROL`: whether operators act on nodes from the console or with the CLI. */
  control: "console" | "cli"
  /** What this guardian's own delegation grants; null when it could not be read. */
  powers: Powers | null
  /** Customer-usable subtree quotas and live usage counts. */
  quotas?: GuardianQuotas | null
}

/** The signed-in person, as the token says. */
export interface Session {
  /** The highest role held; none for an outside auditor. */
  role: Role | null
  /** Holds guardian-external-auditor and no internal role: the console is its audits alone. */
  externalAuditor?: boolean
  /** Initial realm scope from SSR `GET /auth/me` or fixture hint. */
  realmScope?: HumanRealmScope
  /** Initial sub-realm memberships from SSR `GET /auth/me`. */
  memberships?: { realmId: string; realmName: string; access: "viewer" | "operator" }[]
  /** Initial realm roles from SSR `GET /auth/me`. */
  roles?: string[]
  /** Initial resolved permissions from SSR `GET /auth/me`. */
  permissions?: string[]
  /** Their Keycloak id, as `GET /auth/me` names it: their page in Manage is under it. */
  subject: string
  name: string
  username: string
  initials: string
  /**
   * How long the console may sit with nobody at it before it signs out: the
   * idle period Keycloak gave this sign-in. Polling is not use, so without
   * this an open tab would keep its session alive to the SSO maximum.
   */
  idleSeconds: number
}

/** An overlay realm: the guardian realm at depth 0, sub-realms beneath it. */
export interface OverlayRealm {
  id: string
  parent: string | null
  name: string
  depth: number
  cidr: string
  notAfter: string
  /** Its realm ID as anchor names it, `realm1…`, from the API. */
  anchorRealmId: string
  createdBy: string
  createdAt: string
  desc: string
  status?: "active" | "archived"
  archivedAt?: string
}

/** Stream-fallback carriers a genesis node listens on over TCP. */
export type FallbackCarriers = "none" | "tls" | "https" | "both"

/** How a genesis node's stream-fallback listener obtains its outer TLS certificate. */
export type FallbackTls = "self-signed" | "acme"

/** Stream-fallback listener settings for a genesis node. */
export interface NodeFallback {
  carriers: FallbackCarriers
  listenPort: number
  tls: FallbackTls
  domain?: string
  path: string
}

/** A commissioned machine. Its role follows from the overlay realm it sits in. */
export interface ConfluxNode {
  id: string
  realm: string
  name: string
  address: string | null
  publicAddr: string | null
  /** Forward-only gateway member node (no overlay IPv4). */
  gateway: boolean
  /** Internet exit hint for gateway member nodes. */
  exit: boolean
  /** An observer: runs `conflux observe`, with no anchor and no overlay address. */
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
  /** Stream-fallback listener settings (genesis nodes only; null on members). */
  fallback: NodeFallback | null
  /** Null when sealed: the API never returns a node's taints. */
  taints: string[] | null
  anchor: string
  notAfter: string
  lastRenewed: string | null
  status: "active" | "revoked"
  issuedBy: string
  issuedAt: string
  desc: string
  exports: boolean
  /** Whether its export block turned flow records on. */
  flows: boolean
  revokedAt: string | null
  revokedBy: string | null
  /** Who answers for it: the commissioner, until a manager hands it on. */
  owner: { subject: string; username: string | null }
}

export interface RenewalRecord {
  at: string
  nodeId: string
  outcome: "renewed" | "refused"
  reason: string
  source: string
  anchor: string
}

export type Reachability = "unknown" | "public" | "cone NAT" | "symmetric NAT"

/**
 * anchor's reachability classes, numbered as its proto enum numbers them — and
 * so as the API reports them, in-band and from Prometheus alike. 2 is anchor's
 * own PUBLIC: reachable from anywhere, with no NAT in the way.
 */
export const REACHABILITY: Record<number, Reachability> = { 1: "unknown", 2: "public", 3: "cone NAT", 4: "symmetric NAT" }

/** Where a realm's admin node stands. */
export type InBandState = "running" | "starting" | "withheld" | "failed" | "off"

/** The seven gauges a node reports, or why it reports nothing. */
export type NodeTelemetry =
  | {
      silent: true
      why: "revoked" | "export off" | "never reported" | "not heard from"
      /** Why the admin node's last order went unanswered, when it was asked. */
      detail?: string
    }
  | {
      silent: false
      /** The realm's admin node asked it in-band, or its OTLP export said so. */
      source: "in-band" | "otlp"
      last: string
      /** In-band only: OTLP carries no uptime. */
      uptime: string | null
      conn: number
      peers: number
      neigh: number
      reach: Reachability
      /** Null until anchor has exported it: it sends the gauge only when the MTU changes. */
      mtu: number | null
      routes: number
      relay: number
    }
