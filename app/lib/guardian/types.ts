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
  { role: "admin", id: "guardian-admin", what: "Manages realms, accounts, stack settings and compliance." },
  { role: "manager", id: "guardian-manager", what: "Operates all realms or allocated sub-realms, commissions nodes and assigns owners." },
  { role: "auditor", id: "guardian-auditor", what: "Internal auditing, compliance evidence, discovery and read-only records." },
  { role: "user", id: "guardian-user", what: "Read-only access to assigned nodes and enrolment manifest download." },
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

export type ServiceAccountScope =
  | "realms:read"
  | "realms:manage"
  | "accounts:read"
  | "accounts:provision-scoped"
  | "nodes:read"
  | "nodes:manage"
  | "nodes:control"
  | "telemetry:read"
  | "inventory:read"
  | "audit:read"
  | "pki:read"
  | "pki:manage"

export type RealmScope = "all" | "specific" | "own-created"

export interface ScopeMeta {
  scope: ServiceAccountScope
  label: string
  group: "Realms & Accounts" | "Nodes & Control" | "Observability & Audit" | "PKI"
  detail: string
  globalOnly?: boolean
}

export const SERVICE_ACCOUNT_SCOPE_CATALOG: readonly ScopeMeta[] = [
  { scope: "realms:read", label: "Read realms", group: "Realms & Accounts", detail: "List and inspect realms within scope." },
  { scope: "realms:manage", label: "Manage sub-realms", group: "Realms & Accounts", detail: "Mint, rename, and archive sub-realms." },
  { scope: "accounts:read", label: "Read realm members", group: "Realms & Accounts", detail: "List scoped accounts assigned to sub-realms." },
  {
    scope: "accounts:provision-scoped",
    label: "Provision scoped accounts",
    group: "Realms & Accounts",
    detail: "Create and manage sub-realm-scoped guardian-manager accounts.",
  },
  { scope: "nodes:read", label: "Read nodes", group: "Nodes & Control", detail: "List and inspect nodes in scoped realms." },
  { scope: "nodes:manage", label: "Manage nodes", group: "Nodes & Control", detail: "Commission, fetch manifests, revoke, and delete nodes." },
  { scope: "nodes:control", label: "Control nodes", group: "Nodes & Control", detail: "Block/unblock peers, move compartment taints, edit subnets." },
  { scope: "telemetry:read", label: "Read telemetry & flows", group: "Observability & Audit", detail: "Read node health, live in-band metrics, and network flows." },
  { scope: "inventory:read", label: "Read PQC inventory & CBOM", group: "Observability & Audit", detail: "Read cryptographic inventory, migration plans, and CBOM." },
  { scope: "audit:read", label: "Read audit logs", group: "Observability & Audit", detail: "Read control events, sign-ins, and compliance checks." },
  { scope: "pki:read", label: "Read PKI", group: "PKI", detail: "List authorities, certificates, and watched TLS endpoints.", globalOnly: true },
  { scope: "pki:manage", label: "Manage PKI", group: "PKI", detail: "Issue/renew certificates and probe watched endpoints.", globalOnly: true },
] as const

/** traveller's tiers. tier0 is unpaid: its delegation is signed already expired. */
export type Tier = "tier0" | "tier1" | "tier2" | "tier3"
export type IdentityMode = "standalone" | "brokered"
export type Profile = "us-dod" | "au-ism" | "uk-mod"
export type MetricsStore = "ok" | "down" | "none"

/** What `GET /guardian` and the deployment say about this stack. */
/** anchor's powers over the members of a realm, as guardian names them. */
export type Power = "telemetry" | "block" | "taint" | "subnets"

/** Which powers a delegation grants. */
export type Powers = Record<Power, boolean>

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
  /** Null for a credential that names none, as one handed over for an offline deployment may. */
  tier: Tier | null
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
  /** `GUARDIAN_CONSOLE_CONTROL`: whether operators act on nodes from the console or with the CLI. */
  control: "console" | "cli"
  /** What this guardian's own delegation grants; null when it could not be read. */
  powers: Powers | null
}

/** The signed-in person, as the token says. */
export interface Session {
  /** The highest role held; none for an outside auditor. */
  role: Role | null
  /** Holds guardian-external-auditor and no internal role: the console is its audits alone. */
  externalAuditor?: boolean
  /** Fixture/initial manager scope hint before `GET /auth/me` answers (`all` | `specific`). */
  realmScope?: AccountRealmScope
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
