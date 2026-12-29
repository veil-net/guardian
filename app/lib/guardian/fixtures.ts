/**
 * The fixture fleet: what the console shows with no API behind it.
 *
 * Server-side only. `lib/server/fixture-backend.ts` answers the API's paths in
 * the API's shapes from these records, so the browser runs the same requests
 * against them that it runs live, and never imports this module: its records
 * and the work of building them stay off the wire.
 *
 * Flip a field on `DEPLOYMENT` or `SESSION` to see the console's other states:
 * a guardian with no realm credential, a stopped signer, a failing upstream,
 * no metrics store, a pathLen-0 chain, a brokered sign-in, a lower role.
 */
import type {
  ApiAccount,
  ApiAccountEvent,
  ApiConflux,
  ApiControlEvent,
  ApiRealmMember,
  ApiServiceAccount,
  InventoryBlocker,
  InventoryRisk,
} from "./api-types"
import { DAY, h32, ms, seeded, daysLeft, uptime } from "./format"
import { DEFAULT_GENESIS_FALLBACK } from "./fallback"
import { agentScopesAfter } from "./agent-link"
import {
  ROLE_LADDER,
  type ConfluxNode,
  type Deployment,
  type NodeFallback,
  type NodeTelemetry,
  type OverlayRealm,
  type RenewalRecord,
  type Role,
  type Session,
} from "./types"

const UPSTREAM_FAILING = false

/** When this guardian's own realm credential runs out, by upstream state. */
const CREDENTIAL_NOT_AFTER = { online: "2026-10-19T00:00:00Z", failing: "2026-10-08T00:00:00Z" } as const
const CREDENTIAL_LAST_RENEWAL = "2026-09-22T23:10:00Z"
const CREDENTIAL_ERROR = "renewal with Traveller failed: dial tcp: i/o timeout"
const PARENT_REALM_ID = `realm1${h32("parent", 12)}…`

export const DEPLOYMENT: Deployment = {
  name: "Northern Command",
  host: "guardian.example.gov",
  appUrl: "https://guardian.example.gov",
  apiUrl: "https://guardian.example.gov",
  guardianId: "grd_7Q2M4K",
  identityMode: "standalone",
  profile: "us-dod",
  credential: "adopted",
  signer: "up",
  upstream: UPSTREAM_FAILING ? "failing" : "online",
  cut: false,
  metricsStore: "ok",
  nodeCredentialDays: 90,
  delegationDays: 180,
  renewalLeadDays: 14,
  // Not the default (14), so a page that shows it can be told from one that assumes it.
  recordRetentionDays: 21,
  credentialRefused: null,
  credentialUnchecked: null,
  pathLen: 1,
  parent: PARENT_REALM_ID,
  credentialNotAfter: CREDENTIAL_NOT_AFTER[UPSTREAM_FAILING ? "failing" : "online"],
  severedAt: null,
  lastRenewalAt: UPSTREAM_FAILING ? "2026-09-12T23:10:00Z" : CREDENTIAL_LAST_RENEWAL,
  lastRenewalError: UPSTREAM_FAILING ? CREDENTIAL_ERROR : null,
  keycloakUrl: "https://guardian.example.gov/auth",
  otlpEndpoint: "guardian.example.gov:443",
  bindAddr: "0.0.0.0",
  tls: "internal",
  nodeBase: "node:26-trixie-slim",
  ingress: "direct",
  control: "console",
  powers: {
    telemetry: true,
    block: true,
    taint: true,
    subnets: true,
    policy: true,
    data: true,
    defense: true,
    discovery: true,
    protect: true,
    dataNode: true,
  },
  quotas: {
    maxNodes: 50,
    maxRealms: 5,
    nodesUnlimited: false,
    realmsUnlimited: false,
    activeNodes: 11,
    activeSubRealms: 3,
  },
}

export const SESSION: Session = {
  role: "admin",
  // Her account's id in ACCOUNTS, which the fixtures' `/auth/me` answers as hers.
  subject: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0001",
  name: "Rhea Okafor",
  username: "r.okafor",
  initials: "RO",
  idleSeconds: 900,
}

/**
 * The role of the ladder a fixture session is tried as, and answered as: the
 * one its `guardian_fixture_role` cookie names, or `SESSION`'s.
 */
export const fixtureRole = (asked: string | undefined): Role | null =>
  ROLE_LADDER.find((r) => r.role === asked)?.role ?? SESSION.role

/**
 * An auditor from outside, as the fixture console signs one in (the
 * `guardian_fixture_role` cookie set to `external-auditor`): an account
 * holding guardian-external-auditor alone, a member of the open audit.
 */
export const OUTSIDE_AUDITOR: Session = {
  role: null,
  externalAuditor: true,
  subject: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0007",
  name: "Eve Marsh",
  username: "e.marsh",
  initials: "EM",
  idleSeconds: 900,
}

/**
 * A sub-realm-scoped manager, as the fixture console signs one in (the
 * `guardian_fixture_role` cookie set to `scoped-manager`): `guardian-manager`
 * with `realmScope: "specific"` allocated `operator` access to `lab` alone.
 */
export const SCOPED_MANAGER_SESSION: Session = {
  role: "manager",
  roles: ["guardian-manager", "guardian-user"],
  realmScope: "specific",
  subject: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0008",
  name: "Toby Chen",
  username: "t.chen",
  initials: "TC",
  idleSeconds: 900,
}

/** The fixture agent's service account: r.okafor's. */
export const FIXTURE_AGENT_ID = "5f1c0a2e-0000-4000-8000-000000005a03"
/** Its name, as the API names r.okafor's agent (`agentAccountName`), and as its findings, runs and Discover analysis are signed. */
export const FIXTURE_AGENT_NAME = "agent-r.okafor"

export const SERVICE_ACCOUNTS: ApiServiceAccount[] = [
  {
    id: "5f1c0a2e-0000-4000-8000-000000005a01",
    name: "soc-flow-analyst",
    description: "Read-only flow telemetry and PQC inventory analyst for automated SOC triage.",
    clientId: "guardian-sa-soc01a2b",
    subject: "5f1c0a2e-0000-4000-8000-00000000aa01",
    scopes: ["realms:read", "nodes:read", "telemetry:read", "inventory:read"],
    realmScope: "all",
    realmIds: [],
    enabled: true,
    expired: false,
    revoked: false,
    expiresAt: "2026-12-20T00:00:00Z",
    createdBy: "r.okafor",
    createdAt: "2026-08-14T10:15:00Z",
    updatedAt: "2026-09-01T08:00:00Z",
    lastUsedAt: "2026-09-22T22:41:00Z",
    revokedBy: null,
    revokedAt: null,
  },
  {
    id: "5f1c0a2e-0000-4000-8000-000000005a02",
    name: "sandbox-provisioner",
    description: "Mints isolated sub-realms and scoped operator accounts for external labs.",
    clientId: "guardian-sa-lab02c3d",
    subject: "5f1c0a2e-0000-4000-8000-00000000aa02",
    scopes: ["realms:read", "realms:write", "realm-members:read", "realm-members:write", "nodes:read", "nodes:write"],
    realmScope: "own-created",
    realmIds: [],
    enabled: true,
    expired: false,
    revoked: false,
    expiresAt: "2026-12-01T00:00:00Z",
    createdBy: "r.okafor",
    createdAt: "2026-09-02T14:30:00Z",
    updatedAt: "2026-09-02T14:30:00Z",
    lastUsedAt: "2026-09-21T16:12:00Z",
    revokedBy: null,
    revokedAt: null,
  },
  {
    // r.okafor's AI agent (`agent_accounts`), hunting intrusions in every realm.
    id: FIXTURE_AGENT_ID,
    name: FIXTURE_AGENT_NAME,
    description: "r.okafor's AI agent, linked to guardian over MCP: its tasks set what it holds.",
    clientId: "guardian-sa-agt03e4f",
    subject: "5f1c0a2e-0000-4000-8000-00000000aa03",
    scopes: agentScopesAfter([], { tasks: [], block: false }, { tasks: ["hunt"], block: false }),
    realmScope: "all",
    realmIds: [],
    enabled: true,
    expired: false,
    revoked: false,
    expiresAt: "2027-11-01T00:00:00Z",
    createdBy: "r.okafor",
    createdAt: "2026-11-01T09:00:00Z",
    updatedAt: "2026-11-01T09:00:00Z",
    lastUsedAt: "2026-11-03T05:58:00Z",
    revokedBy: null,
    revokedAt: null,
  },
]

export const REALM_MEMBERS: ApiRealmMember[] = [
  {
    id: "5f1c0a2e-0000-4000-8000-000000009001",
    realmId: "lab",
    subject: SCOPED_MANAGER_SESSION.subject,
    username: SCOPED_MANAGER_SESSION.username,
    access: "operator",
    addedBy: "r.okafor",
    addedAt: "2026-09-04T11:20:00Z",
  },
]


/** The guardian realm is always `g`; everything else is a sub-realm of it. */
export const GUARDIAN_REALM_ID = "g"

/** The overlay realms. Each one's anchor realm ID is derived where the fixture backend answers with it. */
export const REALMS: Omit<OverlayRealm, "anchorRealmId">[] = [
  { id: "g", parent: null, name: "guardian", depth: 0, cidr: "10.0.0.0/24", notAfter: "2026-10-19T00:00:00Z", createdBy: "setup.sh", createdAt: "2026-06-02T09:12:00Z", desc: "Genesis tier." },
  { id: "office", parent: "g", name: "office", depth: 1, cidr: "10.20.0.0/24", notAfter: "2026-12-18T00:00:00Z", createdBy: "r.okafor", createdAt: "2026-06-04T14:02:00Z", desc: "HQ workstations and the two site gateways that connect their LAN." },
  { id: "field", parent: "g", name: "field", depth: 1, cidr: "10.30.0.0/22", notAfter: "2026-12-20T00:00:00Z", createdBy: "r.okafor", createdAt: "2026-06-11T08:40:00Z", desc: "Rugged laptops and the vehicle uplink, often off the network for weeks." },
  { id: "lab", parent: "g", name: "lab", depth: 1, cidr: "10.20.0.0/24", notAfter: "2026-10-01T00:00:00Z", createdBy: "m.hale", createdAt: "2026-07-02T16:20:00Z", desc: "Test bench. Reuses the office range on purpose." },
]

interface NodeOpts {
  pub?: string | null
  taints?: string[]
  na?: string
  lr?: string | null
  st?: ConfluxNode["status"]
  by?: string
  ia?: string
  desc?: string
  ex?: boolean
  /** Observes traffic (flow records and the PQC inventory); on wherever export is unless false. */
  fl?: boolean
  ra?: string
  rb?: string
  /** Its owner's username, when not its commissioner's. */
  ow?: string
  /** Forward-only gateway member node. */
  gw?: boolean
  /** Internet exit hint for gateway member node. */
  exit?: boolean
  /** An observer: `conflux observe`, no anchor and no overlay address. */
  obs?: boolean
  /** Commissioned as a PQC RAID data node (`dataNode: true` hint). */
  dataNode?: boolean
  /** Optional site / failure-domain display label for a data node. */
  dataZone?: string
  /** Optional read-only S3 gateway listen hint (never credentials). */
  dataS3Endpoint?: string
  /** Optional storage quota hint (e.g. `500GiB`). */
  dataMaxSize?: string
  /** Whether sealed S3 SigV4 credentials are saved for this node. */
  hasSavedS3Credentials?: boolean
  /** Non-secret AccessKeyID of saved S3 credentials. */
  dataS3AccessKeyId?: string
  /** Commissioned with Defence sensor / active-defence purpose. */
  defense?: boolean
  /** Stream-fallback listener settings for genesis nodes. */
  fb?: NodeFallback
}

/** The fixture accounts' Keycloak ids, for a node's owner (`ACCOUNTS` lists them in full). */
const SUBJECT: Record<string, string> = {
  "r.okafor": "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0001",
  "m.hale": "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0002",
  "s.ibarra": "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0003",
}

export function makeNode(realm: string, name: string, address: string | null, o: NodeOpts = {}): ConfluxNode {
  return {
    id: `n-${name}`,
    realm,
    name,
    address,
    publicAddr: o.pub ?? null,
    gateway: o.gw ?? false,
    exit: o.exit ?? false,
    observer: o.obs ?? false,
    dataNode: o.dataNode ?? false,
    defense: o.defense ?? false,
    dataZone: o.dataZone ?? null,
    dataS3Endpoint: o.dataS3Endpoint ?? null,
    dataMaxSize: o.dataMaxSize ?? null,
    hasSavedS3Credentials: o.hasSavedS3Credentials ?? false,
    dataS3AccessKeyId: o.dataS3AccessKeyId ?? null,
    fallback: realm === GUARDIAN_REALM_ID ? (o.fb ?? DEFAULT_GENESIS_FALLBACK) : null,
    taints: o.taints ?? (realm === GUARDIAN_REALM_ID ? [] : [realm]),
    anchor: `anchor1${h32(name, 38)}`,
    notAfter: o.na ?? "2026-10-20T00:00:00Z",
    lastRenewed: o.lr === undefined ? "2026-09-22T21:14:00Z" : o.lr,
    status: o.st ?? "active",
    issuedBy: o.by ?? "r.okafor",
    issuedAt: o.ia ?? "2026-06-05T10:00:00Z",
    desc: o.desc ?? "",
    exports: o.ex !== false,
    // On wherever export is: the default for a node guardian commissions.
    flows: o.ex !== false && o.fl !== false,
    revokedAt: o.ra ?? null,
    revokedBy: o.rb ?? null,
    owner: { subject: SUBJECT[o.ow ?? o.by ?? "r.okafor"] ?? (o.ow ?? o.by ?? "r.okafor"), username: o.ow ?? o.by ?? "r.okafor" },
  }
}

const N = makeNode

export const NODES: ConfluxNode[] = [
  N("g", "genesis-1", "10.0.0.1", { pub: "guardian.example.gov:4700", na: "2026-10-21T00:00:00Z", lr: "2026-09-21T02:10:00Z", ia: "2026-06-02T09:40:00Z", desc: "Primary bootstrap, colocated with the stack host." }),
  N("g", "genesis-2", "10.0.0.2", { pub: "gen2.example.gov:4700", na: "2026-10-21T00:00:00Z", lr: "2026-09-21T02:12:00Z", ia: "2026-06-02T09:44:00Z", desc: "Second site, separate uplink." }),
  N("g", "genesis-3", "10.0.0.3", { pub: "203.0.113.40:4700", na: "2026-10-20T00:00:00Z", lr: "2026-09-20T03:02:00Z", ia: "2026-06-03T11:00:00Z", desc: "Cloud relay for field units." }),
  N("office", "gateway-1", "10.20.0.1", { na: "2026-10-20T00:00:00Z", desc: "conflux up --subnet 192.168.20.0/24", defense: true }),
  N("office", "gateway-2", "10.20.0.50", { na: "2026-10-19T00:00:00Z", desc: "Pinned address — written into the site firewall.", ow: "m.hale" }),
  N("office", "ws-ops-01", "10.20.0.5", { na: "2026-10-18T00:00:00Z", lr: "2026-09-18T08:00:00Z", dataNode: true, dataZone: "site-a", dataS3Endpoint: "overlay:9000", dataMaxSize: "500GiB", hasSavedS3Credentials: true, dataS3AccessKeyId: "VN8F4A2C91E0B7D3125A" }),
  N("office", "ws-ops-02", "10.20.0.6", { na: "2026-10-18T00:00:00Z", lr: "2026-09-18T08:03:00Z", dataNode: true, dataZone: "site-b", dataS3Endpoint: "overlay:9000" }),
  N("office", "ws-ops-03", "10.20.0.7", { na: "2026-09-27T00:00:00Z", lr: "2026-08-28T07:50:00Z", desc: "Has not renewed on its timer for 26 days." }),
  N("office", "ws-ops-04", "10.20.0.8", { na: "2026-10-17T00:00:00Z", lr: "2026-09-17T09:31:00Z", fl: false }),
  N("field", "uplink-1", "10.30.0.1", { na: "2026-10-21T00:00:00Z", lr: "2026-09-21T12:00:00Z", desc: "Vehicle uplink over --uplink /dev/ttyUSB0:115200.", defense: true }),
  N("field", "rugged-01", null, { na: "2026-10-16T00:00:00Z", lr: "2026-09-16T06:20:00Z", dataNode: true, dataZone: "field-east", dataMaxSize: "100GiB" }),
  N("field", "rugged-02", "10.30.0.11", { na: "2026-10-12T00:00:00Z", lr: "2026-09-12T15:45:00Z", defense: true }),
  N("field", "rugged-03", "10.30.0.12", { na: "2026-09-29T00:00:00Z", lr: "2026-08-30T10:00:00Z" }),
  N("field", "rugged-04", "10.30.0.13", { na: "2026-09-12T00:00:00Z", lr: "2026-08-13T09:00:00Z", desc: "On a shelf since August. Will renew on its next start and keep its address." }),
  N("field", "rugged-05", "10.30.0.14", { na: "2026-09-30T00:00:00Z", lr: "2026-08-31T10:00:00Z", st: "revoked", ra: "2026-09-10T13:22:00Z", rb: "m.hale", desc: "Reported lost in transit." }),
  N("lab", "bench-1", "10.20.0.5", { na: "2026-10-14T00:00:00Z", lr: "2026-09-14T11:00:00Z", by: "m.hale", desc: "Same address as ws-ops-01 — two addresses that never meet." }),
  N("lab", "bench-2", "10.20.0.6", { na: "2026-10-14T00:00:00Z", lr: "2026-09-14T11:02:00Z", by: "m.hale" }),
  N("lab", "bench-3", "10.20.0.7", { na: "2026-10-15T00:00:00Z", lr: "2026-09-15T09:00:00Z", by: "m.hale", ex: false }),
]

const SOURCE_PREFIX: Record<string, string> = { g: "198.51.100.", office: "192.0.2.", field: "100.64.12.", lab: "192.0.2." }

export function seedRenewals(nodes: ConfluxNode[]): RenewalRecord[] {
  const out: RenewalRecord[] = []
  nodes.forEach((n, i) => {
    const source = `${SOURCE_PREFIX[n.realm] ?? "192.0.2."}${20 + i}`
    if (n.lastRenewed && n.status === "active") {
      out.push({ at: n.lastRenewed, nodeId: n.id, outcome: "renewed", reason: "", source, anchor: n.anchor })
    }
    if (n.lastRenewed) {
      for (let k = 1; k <= 4; k++) {
        const at = ms(n.lastRenewed) - k * 30 * DAY
        if (at > ms(n.issuedAt)) {
          out.push({ at: new Date(at).toISOString(), nodeId: n.id, outcome: "renewed", reason: "", source, anchor: n.anchor })
        }
      }
    }
  })
  const lost = nodes.find((n) => n.name === "rugged-05")
  if (lost) {
    for (const at of ["2026-09-23T04:02:00Z", "2026-09-22T16:02:00Z", "2026-09-22T04:01:00Z"]) {
      out.push({ at, nodeId: lost.id, outcome: "refused", reason: "node is revoked", source: "100.64.40.9", anchor: lost.anchor })
    }
  }
  const bench = nodes.find((n) => n.name === "bench-2")
  if (bench) {
    const imposter = `anchor1${h32("imposter", 38)}`
    out.push({ at: "2026-09-22T19:44:00Z", nodeId: bench.id, outcome: "refused", reason: `token belongs to this node but names anchor ${imposter}`, source: "192.0.2.77", anchor: imposter })
  }
  return out.sort((a, b) => ms(b.at) - ms(a.at))
}

/** How long a fixture node's anchor has been up, seeded by name. */
export const uptimeFor = (n: Pick<ConfluxNode, "name">) =>
  seeded(`${n.name}u`, 1, 20) * 86_400 + seeded(`${n.name}h`, 0, 23) * 3600

/**
 * What a node reports now — in-band from its realm's admin node, which reads a
 * node whatever its export block says — or why it is silent.
 */
export function telemetryFor(n: ConfluxNode): NodeTelemetry {
  if (n.status !== "active") return { silent: true, why: "revoked" }
  if (!n.lastRenewed) return { silent: true, why: "never reported", detail: "no route from the admin node" }
  if (daysLeft(n.notAfter) < 0 || n.name === "ws-ops-03")
    return { silent: true, why: "not heard from", detail: "no route from the admin node" }
  const genesis = n.realm === GUARDIAN_REALM_ID
  const gateway = /^(gateway|uplink)/.test(n.name)
  const k = n.name
  return {
    silent: false,
    source: "in-band",
    last: `${seeded(`${k}t`, 4, 28)}s ago`,
    uptime: uptime(uptimeFor(n)),
    conn: genesis ? seeded(`${k}c`, 18, 42) : gateway ? seeded(`${k}c`, 6, 12) : seeded(`${k}c`, 2, 6),
    peers: genesis ? seeded(`${k}p`, 28, 60) : seeded(`${k}p`, 8, 20),
    neigh: genesis ? seeded(`${k}n`, 8, 14) : gateway ? seeded(`${k}n`, 3, 6) : seeded(`${k}n`, 1, 3),
    reach: genesis ? "public" : (["cone NAT", "cone NAT", "symmetric NAT"] as const)[seeded(`${k}r`, 0, 2)],
    mtu: genesis ? 1420 : 1380,
    routes: gateway ? 1 : 0,
    relay: genesis ? seeded(`${k}x`, 6, 31) : 0,
  }
}

/**
 * The people who may sign in, as `GET /accounts` lists them: the signed-in
 * admin first, one of each tier, one who has not finished signing in, one
 * disabled (by r.okafor, as `e2` records it), one Keycloak has locked out, and
 * a Keycloak administrator guardian will not touch.
 */
export const ACCOUNTS: ApiAccount[] = [
  { id: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0001", username: "r.okafor", firstName: "Rhea", lastName: "Okafor", email: "r.okafor@agency.gov", enabled: true, role: "guardian-admin", createdAt: "2026-06-02T09:20:00Z", pending: [], federated: false, protected: null, self: true, lastSignInAt: "2026-11-03T06:02:00Z", lockedOut: false, externalAuditor: false, disabledAt: null, disabledBy: null },
  { id: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0002", username: "m.hale", firstName: "Morgan", lastName: "Hale", email: "m.hale@agency.gov", enabled: true, role: "guardian-manager", createdAt: "2026-06-03T11:05:00Z", pending: [], federated: false, protected: null, self: false, lastSignInAt: "2026-11-02T14:10:00Z", lockedOut: false, externalAuditor: false, disabledAt: null, disabledBy: null },
  { id: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0003", username: "s.ibarra", firstName: "Sol", lastName: "Ibarra", email: null, enabled: true, role: "guardian-auditor", createdAt: "2026-07-14T08:30:00Z", pending: [], federated: false, protected: null, self: false, lastSignInAt: "2026-10-28T09:00:00Z", lockedOut: true, externalAuditor: false, disabledAt: null, disabledBy: null },
  { id: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0004", username: "t.nguyen", firstName: "Thi", lastName: "Nguyen", email: "t.nguyen@agency.gov", enabled: true, role: "guardian-user", createdAt: "2026-09-22T15:40:00Z", pending: ["CONFIGURE_TOTP", "UPDATE_PASSWORD"], federated: false, protected: null, self: false, lastSignInAt: null, lockedOut: false, externalAuditor: false, disabledAt: null, disabledBy: null },
  { id: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0005", username: "j.wren", firstName: "Jo", lastName: "Wren", email: null, enabled: false, role: "guardian-manager", createdAt: "2026-06-20T10:00:00Z", pending: [], federated: false, protected: null, self: false, lastSignInAt: "2026-09-17T11:00:00Z", lockedOut: false, externalAuditor: false, disabledAt: "2026-09-18T07:02:00Z", disabledBy: "r.okafor" },
  { id: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0006", username: "kc-break-glass", firstName: "Break", lastName: "Glass", email: null, enabled: true, role: "guardian-admin", createdAt: "2026-06-02T09:15:00Z", pending: [], federated: false, protected: "holds realm-management realm-admin in Keycloak", self: false, lastSignInAt: null, lockedOut: false, externalAuditor: false, disabledAt: null, disabledBy: null },
]

/** What admins changed through the console, newest first. */
export const ACCOUNT_EVENTS: ApiAccountEvent[] = [
  { id: "e1", at: "2026-09-22T15:40:00Z", actor: "r.okafor", action: "created", target: "t.nguyen", outcome: "done", details: { role: "guardian-user" }, sourceAddr: "10.4.0.12" },
  { id: "e2", at: "2026-09-18T07:02:00Z", actor: "r.okafor", action: "disabled", target: "j.wren", outcome: "done", details: {}, sourceAddr: "10.4.0.12" },
  { id: "e3", at: "2026-07-14T08:30:00Z", actor: "r.okafor", action: "created", target: "s.ibarra", outcome: "done", details: { role: "guardian-auditor" }, sourceAddr: "10.4.0.12" },
  { id: "e4", at: "2026-07-02T16:05:00Z", actor: "r.okafor", action: "role-changed", target: "m.hale", outcome: "done", details: { from: "guardian-auditor", to: "guardian-manager" }, sourceAddr: "10.4.0.17" },
]

/** The AnchorID of a realm's admin node, as the fixtures name it. */
export const adminNodeOf = (realm: string) => `anchor1${h32(`admin-${realm}`, 38)}`

/**
 * The blocks in force, by realm: rugged-05, reported lost, was revoked and
 * blocked at once, so it is shut out of field now rather than when its
 * credential lapses.
 */
export const BLOCKS: { realm: string; node: string; since: string; until: string | null; reason: string }[] = [
  { realm: "field", node: "rugged-05", since: "2026-09-10T13:22:30Z", until: null, reason: "Revoked rugged-05" },
]

/** What operators did to machines through the console, newest first. */
export const CONTROL_EVENTS: (ApiControlEvent & { realm: string })[] = [
  {
    id: "c1",
    realm: "field",
    at: "2026-09-10T13:22:30Z",
    actor: "r.okafor",
    nodeId: "n-rugged-05",
    action: "blocked",
    outcome: "done",
    details: { reason: "Revoked rugged-05", notAfter: null, reached: 4 },
    message: null,
    sourceAddr: "10.4.0.12",
  },
]

/** What the fixture backend answers as a new temporary password, so screenshots stay still. */
export const FIXTURE_TEMPORARY_PASSWORD = "Hq7#vR2m-Kx9pW!c4ZtB"

/**
 * A stand-in for the manifest the API returns, in its shape
 * (`api/src/conflux-node/conflux-node.manifest.ts`): base64 of the document
 * `conflux enrol` reads.
 */
export function fixtureManifest(n: ConfluxNode, deployment: Deployment, cidr: string) {
  const genesis = n.realm === GUARDIAN_REALM_ID
  const port = n.publicAddr ? Number(n.publicAddr.split(":").at(-1)) : NaN
  const fb = n.fallback
  const doc = {
    formatVersion: 1,
    kind: "anchor",
    realm: `realm1${h32(n.realm, 38)}`,
    genesis: h32("genesis", 64),
    identity: h32(`${n.name}seed`, 64),
    chain: h32(`${n.name}chain`, 180),
    notAfter: n.notAfter,
    issuedAt: n.issuedAt,
    bootstrap: [`${deployment.host}:4700`, "gen2.example.gov:4700"],
    fallbackPeers: [
      `anchor1${h32("genesis-1", 38)}@tls://${deployment.host}:443`,
      `anchor1${h32("genesis-1", 38)}@https://${deployment.host}/anchor`,
    ],
    taints: n.taints ?? [],
    renewalUrl: `${deployment.apiUrl}/nodes/${n.id}/credential`,
    renewalAuth: "node-secret",
    renewalSecret: `${n.id}.${h32(`${n.name}b`, 40)}`,
    useExit: false,
    ...(!genesis && !n.gateway && n.address ? { ipv4: `${n.address}/${cidr.split("/")[1]}` } : {}),
    ...(genesis ? { relay: true, ...(Number.isInteger(port) && port > 0 ? { listenPort: port } : {}) } : {}),
    ...(n.dataNode ? { dataNode: true } : {}),
    ...(genesis && fb && fb.carriers !== "none"
      ? {
          fallbackListen: `:${fb.listenPort}`,
          ...(fb.tls === "acme" && fb.domain ? { fallbackDomain: fb.domain } : {}),
          ...(fb.carriers === "https" || fb.carriers === "both" ? { fallbackPath: fb.path } : {}),
        }
      : {}),
    ...(!genesis && n.gateway ? { gateway: true, ...(n.exit ? { exit: true } : {}) } : {}),
  }
  return btoa(JSON.stringify(doc))
}

/**
 * A stand-in for an operator's control manifest (`controlManifest` in the same
 * API file): anchor's fields, relay off, and no renewal fields, so conflux
 * runs it to its expiry.
 */
export function fixtureControlManifest(
  realmName: string,
  c: { taint: string; issuedAt: string; notAfter: string },
  deployment: Deployment
) {
  const doc = {
    formatVersion: 1,
    kind: "anchor",
    realm: `realm1${h32(realmName, 38)}`,
    genesis: h32("genesis", 64),
    identity: h32(`${c.taint}seed`, 64),
    chain: h32(`${c.taint}chain`, 180),
    notAfter: c.notAfter,
    issuedAt: c.issuedAt,
    bootstrap: [`${deployment.host}:4700`, "gen2.example.gov:4700"],
    taints: [c.taint],
    relay: false,
    useExit: false,
  }
  return btoa(JSON.stringify(doc))
}

/**
 * One service pair as conflux's observer saw it — an application on the
 * machines that observe, and the service it reached — with the risk the API
 * would give it under NIST/OMB. `lib/server/fixture-inventory.ts` answers the
 * inventory routes from these, by window, source and policy.
 */
export interface ObservedPair {
  realm: string
  server: string
  port: number
  transport: "tcp" | "udp"
  protocol: string | null
  tlsVersion: string | null
  application: string | null
  source: "interfaces" | "overlay"
  /** The overlay peer, for a pair between managed machines. */
  peer?: string
  keyExchange: "pqc" | "hybrid" | "classical" | "none" | "resumed" | "unknown"
  group: string | null
  risk: InventoryRisk
  riskReason: string
  blocker?: InventoryBlocker
  /** Each machine that saw it: its flows, and how many minutes ago it last did. */
  seenBy: { name: string; flows: number; ago: number }[]
  firstSeen: string
  /** What it was until a change in the window: a pair that became quantum-safe, or regressed. */
  was?: { risk: InventoryRisk; until: string }
  why: string
  evidence: Record<string, string | number | boolean | string[]>
  acceptsClassical: boolean | null
  /** Bytes to the server and back, in all. */
  bytes: [number, number]
}

const MIB = 1024 * 1024

/** What a current OpenSSL or GnuTLS client offers, ML-KEM first. */
const MODERN = ["X25519MLKEM768", "x25519", "secp256r1", "x448", "secp384r1", "secp521r1", "ffdhe2048", "ffdhe3072"]
/** Go's crypto/tls since 1.24. */
const GO = ["X25519MLKEM768", "x25519", "secp256r1", "secp384r1", "secp521r1"]
/** A client built before post-quantum groups were on by default. */
const CLASSICAL = ["x25519", "secp256r1", "x448", "secp521r1", "secp384r1"]
const SIGNATURES = ["ecdsa_secp256r1_sha256", "rsa_pss_rsae_sha256", "ed25519", "rsa_pss_rsae_sha384", "rsa_pkcs1_sha256"]

/**
 * A TLS 1.3 handshake's facts, as the API keeps them: the observer's attribute
 * names less anchor's `anchor.observed_flow.` prefix. No certificate: TLS 1.3
 * encrypts it.
 */
function tls13(offered: string[], shares: string[], chosen: string, cipher: string, alpn: string[] = []) {
  return {
    "tls.protocol.version": "TLS 1.3",
    "tls.cipher": cipher,
    "tls.curve": chosen,
    "tls.supported_groups": offered,
    "tls.key_share_groups": shares,
    "tls.alpn": alpn,
    "tls.ech": false,
    "tls.signature_schemes": SIGNATURES,
  }
}

/** A TLS 1.2 or older handshake's facts: the certificate is in the clear, so it is there too. */
function tlsOld(version: string, offered: string[], cipher: string, chosen: string | null, key = "rsa-2048") {
  return {
    "tls.protocol.version": `TLS ${version}`,
    "tls.cipher": cipher,
    ...(chosen ? { "tls.curve": chosen } : {}),
    "tls.supported_groups": offered,
    "tls.key_share_groups": offered.includes("X25519MLKEM768") ? ["X25519MLKEM768", "x25519"] : ["x25519"],
    "tls.signature_schemes": SIGNATURES,
    "tls.certificate.public_key": key.split("-")[0],
    "tls.certificate.key_bits": Number(key.split("-")[1] ?? 256),
    "tls.certificate.signature": "sha256WithRSAEncryption",
  }
}

/** An SSH key exchange: both sides' methods are in the clear. */
function ssh(kex: string, client: string[], software = "OpenSSH_10.0") {
  return {
    "ssh.kex": kex,
    "ssh.client_kex": client,
    "ssh.host_key": "ssh-ed25519",
    "ssh.cipher": "chacha20-poly1305@openssh.com",
    "ssh.client_software": software,
    "ssh.server_software": software,
  }
}

const SSH_PQ = ["mlkem768x25519-sha256", "sntrup761x25519-sha512", "curve25519-sha256", "ecdh-sha2-nistp256"]
const SAFE = "Hybrid key exchange with ML-KEM"
const HIGH = "Classical key exchange: harvest now, decrypt later"
const RSA = "RSA key transport, no forward secrecy"
const AES256 = "TLS_AES_256_GCM_SHA384"
const AES128 = "TLS_AES_128_GCM_SHA256"

const all4 = (flows: number, ago: number) =>
  ["gateway-1", "gateway-2", "ws-ops-01", "ws-ops-02"].map((name, i) => ({ name, flows: flows - i * 3, ago: ago + i }))
const genesis = (flows: number, ago: number) =>
  ["genesis-1", "genesis-2", "genesis-3"].map((name, i) => ({ name, flows: flows - i, ago: ago + i }))

/** A machine's own TLS to this guardian: conflux renewing, anchord exporting. Go's defaults, so hybrid. */
const toGuardian = (realm: string, application: "conflux" | "anchord", seenBy: ObservedPair["seenBy"]): ObservedPair => ({
  realm,
  server: "guardian.example.gov",
  port: 443,
  transport: "tcp",
  protocol: "tls",
  tlsVersion: "TLS 1.3",
  application,
  source: "interfaces",
  keyExchange: "hybrid",
  group: "X25519MLKEM768",
  risk: "safe",
  riskReason: SAFE,
  seenBy,
  firstSeen: "2026-09-02T08:10:00Z",
  why: "The key exchange used X25519MLKEM768 (ML-KEM-768, FIPS 203).",
  evidence: tls13(GO, ["X25519MLKEM768", "x25519"], "X25519MLKEM768", AES128, application === "conflux" ? ["http/1.1"] : ["h2"]),
  acceptsClassical: false,
  bytes: application === "conflux" ? [3.1 * MIB, 9.4 * MIB] : [212 * MIB, 4.2 * MIB],
})

export const OBSERVED: ObservedPair[] = [
  // office: gateway-1, gateway-2, ws-ops-01 and ws-ops-02 observe; ws-ops-03 is
  // silent and ws-ops-04 was commissioned without the observer.
  {
    realm: "office", server: "10.20.0.12", port: 5432, transport: "tcp", protocol: "tls", tlsVersion: "TLS 1.3", application: "psql", source: "interfaces",
    keyExchange: "classical", group: "x25519", risk: "high", riskReason: HIGH, blocker: "server",
    seenBy: [{ name: "ws-ops-01", flows: 41, ago: 20 }, { name: "ws-ops-02", flows: 12, ago: 130 }],
    firstSeen: "2026-09-16T09:12:00Z",
    why: "The client offered ML-KEM-768, but the server chose x25519, which is quantum-vulnerable. The server must change.",
    evidence: { ...tls13(MODERN, ["X25519MLKEM768", "x25519"], "x25519", AES256, ["postgresql"]), "network.protocol.name": "postgres" },
    acceptsClassical: true, bytes: [2.3 * MIB, 16.1 * MIB],
  },
  {
    realm: "office", server: "10.20.0.9", port: 6514, transport: "tcp", protocol: "tls", tlsVersion: "TLS 1.2", application: "rsyslogd", source: "interfaces",
    keyExchange: "classical", group: "rsa", risk: "critical", riskReason: RSA, blocker: "server",
    seenBy: [{ name: "gateway-1", flows: 288, ago: 1 }, { name: "gateway-2", flows: 276, ago: 1 }],
    firstSeen: "2026-09-02T08:12:00Z",
    why: "The session keys were encrypted with the server's RSA key, so anyone who obtains that key can decrypt recorded traffic without a quantum computer.",
    evidence: tlsOld("1.2", MODERN, "TLS_RSA_WITH_AES_256_GCM_SHA384", null),
    acceptsClassical: true, bytes: [96 * MIB, 0.4 * MIB],
  },
  {
    realm: "office", server: "ldap.office.example.gov", port: 636, transport: "tcp", protocol: "tls", tlsVersion: "TLS 1.2", application: "sssd_be", source: "interfaces",
    keyExchange: "classical", group: "rsa", risk: "critical", riskReason: RSA, blocker: "server",
    seenBy: all4(64, 6), firstSeen: "2026-09-02T08:11:00Z",
    why: "The session keys were encrypted with the server's RSA key, so anyone who obtains that key can decrypt recorded traffic without a quantum computer.",
    evidence: tlsOld("1.2", MODERN, "TLS_RSA_WITH_AES_128_GCM_SHA256", null),
    acceptsClassical: true, bytes: [1.2 * MIB, 6.8 * MIB],
  },
  {
    realm: "office", server: "10.20.0.31", port: 631, transport: "tcp", protocol: "tls", tlsVersion: "TLS 1.1", application: "ipps", source: "interfaces",
    keyExchange: "classical", group: "secp256r1", risk: "critical", riskReason: "TLS 1.1", blocker: "server",
    seenBy: all4(14, 60), firstSeen: "2026-09-04T10:20:00Z",
    why: "TLS 1.1 is deprecated and has known weaknesses that need no quantum computer to exploit.",
    evidence: tlsOld("1.1", MODERN, "TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA", "secp256r1"),
    acceptsClassical: true, bytes: [38 * MIB, 0.2 * MIB],
  },
  {
    realm: "office", server: "10.20.0.40", port: 443, transport: "tcp", protocol: "tls", tlsVersion: "TLS 1.0", application: "firefox", source: "interfaces",
    keyExchange: "classical", group: "rsa", risk: "critical", riskReason: "TLS 1.0", blocker: "server",
    seenBy: [{ name: "ws-ops-02", flows: 3, ago: 180 }], firstSeen: "2026-09-21T14:02:00Z",
    why: "TLS 1.0 is deprecated and has known weaknesses that need no quantum computer to exploit.",
    evidence: tlsOld("1.0", MODERN, "TLS_RSA_WITH_AES_128_CBC_SHA", null, "rsa-1024"),
    acceptsClassical: true, bytes: [0.1 * MIB, 1.9 * MIB],
  },
  {
    realm: "office", server: "pkg.office.example.gov", port: 80, transport: "tcp", protocol: null, tlsVersion: null, application: "apt", source: "interfaces",
    keyExchange: "none", group: null, risk: "none", riskReason: "No cryptographic protocol",
    seenBy: [{ name: "gateway-1", flows: 8, ago: 240 }, { name: "gateway-2", flows: 8, ago: 241 }], firstSeen: "2026-09-03T03:00:00Z",
    why: "This traffic carries no cryptographic protocol, so there is no key exchange to assess.",
    evidence: { "network.protocol.name": "http" },
    acceptsClassical: null, bytes: [0.3 * MIB, 41 * MIB],
  },
  {
    realm: "office", server: "intranet.office.example.gov", port: 443, transport: "tcp", protocol: "tls", tlsVersion: "TLS 1.3", application: "curl", source: "interfaces",
    keyExchange: "classical", group: "x25519", risk: "high", riskReason: HIGH, blocker: "server",
    seenBy: [{ name: "ws-ops-01", flows: 18, ago: 25 }, { name: "ws-ops-02", flows: 9, ago: 60 }, { name: "gateway-1", flows: 3, ago: 200 }, { name: "gateway-2", flows: 2, ago: 300 }],
    firstSeen: "2026-09-05T08:00:00Z", was: { risk: "safe", until: "2026-09-20T07:40:00Z" },
    why: "The client offered ML-KEM-768, but the server chose x25519, which is quantum-vulnerable. The server must change.",
    evidence: tls13(MODERN, ["X25519MLKEM768", "x25519"], "x25519", AES256, ["h2", "http/1.1"]),
    acceptsClassical: true, bytes: [0.6 * MIB, 3.2 * MIB],
  },
  {
    realm: "office", server: "nexus.office.example.gov", port: 8443, transport: "tcp", protocol: "tls", tlsVersion: "TLS 1.3", application: "java", source: "interfaces",
    keyExchange: "classical", group: "x25519", risk: "high", riskReason: HIGH, blocker: "server",
    seenBy: [{ name: "ws-ops-01", flows: 14, ago: 14 }, { name: "ws-ops-02", flows: 6, ago: 50 }, { name: "gateway-1", flows: 1, ago: 900 }],
    firstSeen: "2026-09-08T09:30:00Z",
    why: "The client offered ML-KEM-768, but the server chose x25519, which is quantum-vulnerable. The server must change.",
    evidence: tls13(["X25519MLKEM768", "x25519", "secp256r1", "secp384r1"], ["x25519"], "x25519", AES256),
    acceptsClassical: true, bytes: [14 * MIB, 220 * MIB],
  },
  {
    realm: "office", server: "mail.example.gov", port: 443, transport: "tcp", protocol: "tls", tlsVersion: "TLS 1.2", application: "thunderbird", source: "interfaces",
    keyExchange: "classical", group: "x25519", risk: "high", riskReason: HIGH, blocker: "server",
    seenBy: [{ name: "ws-ops-01", flows: 20, ago: 9 }, { name: "ws-ops-02", flows: 15, ago: 11 }, { name: "gateway-1", flows: 2, ago: 1000 }],
    firstSeen: "2026-09-02T09:00:00Z",
    why: "The client offered ML-KEM-768, but the server chose x25519, which is quantum-vulnerable. The server must change.",
    evidence: tlsOld("1.2", MODERN, "TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384", "x25519"),
    acceptsClassical: true, bytes: [4.4 * MIB, 61 * MIB],
  },
  {
    realm: "office", server: "10.20.0.32", port: 443, transport: "tcp", protocol: "tls", tlsVersion: "TLS 1.3", application: "firefox", source: "interfaces",
    keyExchange: "classical", group: "x25519", risk: "high", riskReason: HIGH, blocker: "server",
    seenBy: [{ name: "ws-ops-02", flows: 7, ago: 7080 }], firstSeen: "2026-09-09T13:00:00Z",
    why: "The client offered ML-KEM-768, but the server chose x25519, which is quantum-vulnerable. The server must change.",
    evidence: tls13(MODERN, ["X25519MLKEM768", "x25519"], "x25519", AES128, ["h2"]),
    acceptsClassical: true, bytes: [0.2 * MIB, 5.1 * MIB],
  },
  {
    realm: "office", server: "10.20.0.30", port: 10051, transport: "tcp", protocol: "tls", tlsVersion: "TLS 1.3", application: "zabbix_agent2", source: "interfaces",
    keyExchange: "classical", group: "x25519", risk: "high", riskReason: HIGH, blocker: "client",
    seenBy: [{ name: "gateway-1", flows: 1440, ago: 1 }, { name: "gateway-2", flows: 1436, ago: 1 }], firstSeen: "2026-09-02T08:10:00Z",
    why: "The client offered no post-quantum group, so the server chose x25519, which is quantum-vulnerable. The client must change.",
    evidence: tls13(["x25519", "secp256r1", "secp384r1", "secp521r1"], ["x25519"], "x25519", AES128),
    acceptsClassical: true, bytes: [31 * MIB, 2.2 * MIB],
  },
  {
    realm: "office", server: "api.snapcraft.io", port: 443, transport: "tcp", protocol: "tls", tlsVersion: "TLS 1.3", application: "snapd", source: "interfaces",
    keyExchange: "classical", group: "x25519", risk: "high", riskReason: HIGH, blocker: "client",
    seenBy: all4(22, 31), firstSeen: "2026-09-02T08:30:00Z",
    why: "The client offered no post-quantum group, so the server chose x25519, which is quantum-vulnerable. The client must change.",
    evidence: tls13(["x25519", "secp256r1", "secp384r1"], ["x25519"], "x25519", AES128, ["h2"]),
    acceptsClassical: true, bytes: [0.9 * MIB, 7.7 * MIB],
  },
  {
    realm: "office", server: "registry.npmjs.org", port: 443, transport: "tcp", protocol: "tls", tlsVersion: "TLS 1.3", application: "node", source: "interfaces",
    keyExchange: "classical", group: "x25519", risk: "high", riskReason: HIGH, blocker: "client",
    seenBy: [{ name: "ws-ops-01", flows: 40, ago: 15 }, { name: "ws-ops-02", flows: 22, ago: 45 }], firstSeen: "2026-09-03T10:00:00Z",
    why: "The client offered no post-quantum group, so the server chose x25519, which is quantum-vulnerable. The client must change; the server already negotiates post-quantum key exchange with other clients.",
    evidence: tls13(CLASSICAL, ["x25519"], "x25519", AES128, ["http/1.1"]),
    acceptsClassical: true, bytes: [1.1 * MIB, 88 * MIB],
  },
  {
    realm: "office", server: "registry.npmjs.org", port: 443, transport: "tcp", protocol: "tls", tlsVersion: "TLS 1.3", application: "curl", source: "interfaces",
    keyExchange: "hybrid", group: "X25519MLKEM768", risk: "safe", riskReason: SAFE,
    seenBy: [{ name: "ws-ops-01", flows: 4, ago: 600 }], firstSeen: "2026-09-12T15:00:00Z",
    why: "The key exchange used X25519MLKEM768 (ML-KEM-768, FIPS 203).",
    evidence: tls13(MODERN, ["X25519MLKEM768", "x25519"], "X25519MLKEM768", AES256, ["h2"]),
    acceptsClassical: true, bytes: [0.01 * MIB, 0.3 * MIB],
  },
  {
    realm: "office", server: "files.pythonhosted.org", port: 443, transport: "tcp", protocol: "tls", tlsVersion: "TLS 1.3", application: "python3.11", source: "interfaces",
    keyExchange: "classical", group: "x25519", risk: "high", riskReason: HIGH, blocker: "client",
    seenBy: [{ name: "ws-ops-01", flows: 9, ago: 70 }, { name: "ws-ops-02", flows: 3, ago: 400 }], firstSeen: "2026-09-06T11:00:00Z",
    why: "The client offered no post-quantum group, so the server chose x25519, which is quantum-vulnerable. The client must change; the server already negotiates post-quantum key exchange with other clients.",
    evidence: tls13(CLASSICAL, ["x25519"], "x25519", AES256, ["http/1.1"]),
    acceptsClassical: true, bytes: [0.2 * MIB, 14 * MIB],
  },
  {
    realm: "office", server: "files.pythonhosted.org", port: 443, transport: "tcp", protocol: "tls", tlsVersion: "TLS 1.3", application: "uv", source: "interfaces",
    keyExchange: "hybrid", group: "X25519MLKEM768", risk: "safe", riskReason: SAFE,
    seenBy: [{ name: "ws-ops-02", flows: 5, ago: 200 }], firstSeen: "2026-09-15T09:00:00Z",
    why: "The key exchange used X25519MLKEM768 (ML-KEM-768, FIPS 203).",
    evidence: tls13(["X25519MLKEM768", "x25519", "secp256r1", "secp384r1"], ["X25519MLKEM768", "x25519"], "X25519MLKEM768", AES128, ["h2"]),
    acceptsClassical: true, bytes: [0.1 * MIB, 9 * MIB],
  },
  {
    realm: "office", server: "198.51.100.7", port: 500, transport: "udp", protocol: "ikev2", tlsVersion: null, application: "charon", source: "interfaces",
    keyExchange: "classical", group: "ecp256", risk: "high", riskReason: HIGH, blocker: "client",
    seenBy: [{ name: "gateway-2", flows: 24, ago: 240 }], firstSeen: "2026-09-02T08:15:00Z",
    why: "The client offered no post-quantum group, so the server chose ecp256, which is quantum-vulnerable. The client must change.",
    evidence: {},
    acceptsClassical: true, bytes: [0.4 * MIB, 0.4 * MIB],
  },
  {
    realm: "office", server: "vpn.partner.example.net", port: 1194, transport: "udp", protocol: "openvpn", tlsVersion: "TLS 1.3", application: "openvpn", source: "interfaces",
    keyExchange: "classical", group: "secp384r1", risk: "high", riskReason: HIGH, blocker: "client",
    seenBy: [{ name: "gateway-1", flows: 96, ago: 8 }], firstSeen: "2026-09-02T08:20:00Z",
    why: "The client offered no post-quantum group, so the server chose secp384r1, which is quantum-vulnerable. The client must change.",
    evidence: tls13(["secp384r1", "x25519"], ["secp384r1"], "secp384r1", AES256),
    acceptsClassical: true, bytes: [380 * MIB, 1210 * MIB],
  },
  {
    realm: "office", server: "10.20.0.50", port: 22, transport: "tcp", protocol: "ssh", tlsVersion: null, application: "ssh", source: "overlay", peer: "gateway-2",
    keyExchange: "hybrid", group: "sntrup761x25519-sha512", risk: "medium", riskReason: "Post-quantum, not NIST-standard",
    seenBy: [{ name: "ws-ops-01", flows: 4, ago: 35 }], firstSeen: "2026-09-10T16:00:00Z",
    why: "sntrup761x25519-sha512 is post-quantum but not a NIST standard (FIPS 203).",
    evidence: ssh("sntrup761x25519-sha512", ["sntrup761x25519-sha512", "curve25519-sha256", "ecdh-sha2-nistp256"], "OpenSSH_9.2p1"),
    acceptsClassical: null, bytes: [2 * MIB, 0.3 * MIB],
  },
  {
    realm: "office", server: "github.com", port: 22, transport: "tcp", protocol: "ssh", tlsVersion: null, application: "ssh", source: "interfaces",
    keyExchange: "hybrid", group: "mlkem768x25519-sha256", risk: "safe", riskReason: SAFE,
    seenBy: [{ name: "ws-ops-01", flows: 6, ago: 80 }, { name: "ws-ops-02", flows: 3, ago: 300 }, { name: "gateway-1", flows: 1, ago: 1200 }],
    firstSeen: "2026-09-04T09:00:00Z", was: { risk: "medium", until: "2026-09-18T10:00:00Z" },
    why: "The key exchange used mlkem768x25519-sha256 (ML-KEM-768, FIPS 203).",
    evidence: ssh("mlkem768x25519-sha256", SSH_PQ),
    acceptsClassical: false, bytes: [0.3 * MIB, 12 * MIB],
  },
  {
    realm: "office", server: "10.20.0.1", port: 22, transport: "tcp", protocol: "ssh", tlsVersion: null, application: "ssh", source: "overlay", peer: "gateway-1",
    keyExchange: "hybrid", group: "mlkem768x25519-sha256", risk: "safe", riskReason: SAFE,
    seenBy: [{ name: "ws-ops-01", flows: 12, ago: 12 }, { name: "ws-ops-02", flows: 8, ago: 40 }, { name: "gateway-2", flows: 3, ago: 300 }],
    firstSeen: "2026-09-02T09:30:00Z",
    why: "The key exchange used mlkem768x25519-sha256 (ML-KEM-768, FIPS 203).",
    evidence: ssh("mlkem768x25519-sha256", SSH_PQ),
    acceptsClassical: false, bytes: [0.8 * MIB, 2.6 * MIB],
  },
  {
    realm: "office", server: "1.1.1.1", port: 853, transport: "tcp", protocol: "tls", tlsVersion: "TLS 1.3", application: "systemd-resolved", source: "interfaces",
    keyExchange: "hybrid", group: "X25519MLKEM768", risk: "safe", riskReason: SAFE,
    seenBy: all4(41, 2), firstSeen: "2026-09-02T08:10:00Z",
    why: "The key exchange used X25519MLKEM768 (ML-KEM-768, FIPS 203).",
    evidence: tls13(MODERN, ["X25519MLKEM768", "x25519"], "X25519MLKEM768", AES256, ["dot"]),
    acceptsClassical: true, bytes: [0.4 * MIB, 1.3 * MIB],
  },
  {
    realm: "office", server: "api.github.com", port: 443, transport: "tcp", protocol: "tls", tlsVersion: "TLS 1.3", application: "git-remote-https", source: "interfaces",
    keyExchange: "hybrid", group: "X25519MLKEM768", risk: "safe", riskReason: SAFE,
    seenBy: [{ name: "ws-ops-01", flows: 30, ago: 4 }, { name: "ws-ops-02", flows: 22, ago: 9 }, { name: "gateway-1", flows: 2, ago: 600 }],
    firstSeen: "2026-09-02T10:00:00Z",
    why: "The key exchange used X25519MLKEM768 (ML-KEM-768, FIPS 203).",
    evidence: tls13(MODERN, ["X25519MLKEM768", "x25519"], "X25519MLKEM768", AES128, ["h2"]),
    acceptsClassical: true, bytes: [3 * MIB, 47 * MIB],
  },
  {
    realm: "office", server: "deb.debian.org", port: 443, transport: "tcp", protocol: "tls", tlsVersion: "TLS 1.3", application: "apt", source: "interfaces",
    keyExchange: "hybrid", group: "X25519MLKEM768", risk: "safe", riskReason: SAFE,
    seenBy: all4(16, 90), firstSeen: "2026-09-02T03:00:00Z", was: { risk: "high", until: "2026-09-19T03:10:00Z" },
    why: "The key exchange used X25519MLKEM768 (ML-KEM-768, FIPS 203).",
    evidence: tls13(MODERN, ["X25519MLKEM768", "x25519"], "X25519MLKEM768", AES256, ["http/1.1"]),
    acceptsClassical: true, bytes: [0.6 * MIB, 310 * MIB],
  },
  {
    realm: "office", server: "www.google.com", port: 443, transport: "udp", protocol: "quic", tlsVersion: "TLS 1.3", application: "chrome", source: "interfaces",
    keyExchange: "hybrid", group: "X25519MLKEM768", risk: "safe", riskReason: SAFE,
    seenBy: [{ name: "ws-ops-01", flows: 50, ago: 7 }], firstSeen: "2026-09-02T09:05:00Z",
    why: "The key exchange used X25519MLKEM768 (ML-KEM-768, FIPS 203).",
    evidence: { ...tls13(["X25519MLKEM768", "x25519", "secp256r1", "secp384r1"], ["X25519MLKEM768", "x25519"], "X25519MLKEM768", AES128, ["h3"]), "quic.version": "1" },
    acceptsClassical: true, bytes: [6 * MIB, 140 * MIB],
  },
  {
    realm: "office", server: "time.cloudflare.com", port: 4460, transport: "tcp", protocol: "tls", tlsVersion: "TLS 1.3", application: "chronyd", source: "interfaces",
    keyExchange: "hybrid", group: "X25519MLKEM768", risk: "safe", riskReason: SAFE,
    seenBy: [{ name: "gateway-1", flows: 12, ago: 12 }, { name: "gateway-2", flows: 12, ago: 13 }], firstSeen: "2026-09-02T08:10:00Z",
    why: "The key exchange used X25519MLKEM768 (ML-KEM-768, FIPS 203).",
    evidence: tls13(MODERN, ["X25519MLKEM768", "x25519"], "X25519MLKEM768", AES128, ["ntske/1"]),
    acceptsClassical: true, bytes: [0.02 * MIB, 0.05 * MIB],
  },
  {
    realm: "office", server: "vault.office.example.gov", port: 8200, transport: "tcp", protocol: "tls", tlsVersion: "TLS 1.3", application: "vault", source: "interfaces",
    keyExchange: "hybrid", group: "SecP384r1MLKEM1024", risk: "safe", riskReason: SAFE,
    seenBy: [{ name: "gateway-1", flows: 12, ago: 20 }, { name: "gateway-2", flows: 10, ago: 22 }], firstSeen: "2026-09-02T08:40:00Z",
    why: "The key exchange used SecP384r1MLKEM1024 (ML-KEM-1024, FIPS 203).",
    evidence: tls13(["SecP384r1MLKEM1024", "X25519MLKEM768", "x25519", "secp384r1"], ["SecP384r1MLKEM1024"], "SecP384r1MLKEM1024", AES256, ["h2"]),
    acceptsClassical: false, bytes: [0.3 * MIB, 0.9 * MIB],
  },
  toGuardian("office", "conflux", all4(24, 3)),
  toGuardian("office", "anchord", all4(1440, 1)),
  {
    realm: "office", server: "login.microsoftonline.com", port: 443, transport: "tcp", protocol: "tls", tlsVersion: "TLS 1.3", application: "firefox", source: "interfaces",
    keyExchange: "resumed", group: null, risk: "unassessed", riskReason: "Resumed session: no key exchange observed",
    seenBy: [{ name: "ws-ops-02", flows: 5, ago: 16 }], firstSeen: "2026-09-14T08:00:00Z",
    why: "Every flow resumed an earlier session, so no key exchange was observed.",
    evidence: { "tls.protocol.version": "TLS 1.3", "tls.resumed": true, "tls.cipher": AES128 },
    acceptsClassical: null, bytes: [0.1 * MIB, 0.8 * MIB],
  },
  {
    realm: "office", server: "s3.eu-west-1.amazonaws.com", port: 443, transport: "tcp", protocol: "tls", tlsVersion: null, application: "restic", source: "interfaces",
    keyExchange: "unknown", group: null, risk: "unassessed", riskReason: "Key exchange not observed",
    seenBy: [{ name: "gateway-2", flows: 2, ago: 95 }], firstSeen: "2026-09-21T02:00:00Z",
    why: "The full handshake was not observed, so the key exchange is unknown.",
    evidence: { "joined": true },
    acceptsClassical: null, bytes: [640 * MIB, 0.5 * MIB],
  },

  // The guardian realm: the genesis nodes observe their own traffic.
  toGuardian("g", "conflux", genesis(24, 4)),
  toGuardian("g", "anchord", genesis(1440, 1)),
  {
    realm: "g", server: "deb.debian.org", port: 443, transport: "tcp", protocol: "tls", tlsVersion: "TLS 1.3", application: "apt", source: "interfaces",
    keyExchange: "hybrid", group: "X25519MLKEM768", risk: "safe", riskReason: SAFE,
    seenBy: genesis(8, 95), firstSeen: "2026-09-02T03:00:00Z",
    why: "The key exchange used X25519MLKEM768 (ML-KEM-768, FIPS 203).",
    evidence: tls13(MODERN, ["X25519MLKEM768", "x25519"], "X25519MLKEM768", AES256, ["http/1.1"]),
    acceptsClassical: true, bytes: [0.3 * MIB, 120 * MIB],
  },
  {
    realm: "g", server: "time.cloudflare.com", port: 4460, transport: "tcp", protocol: "tls", tlsVersion: "TLS 1.3", application: "chronyd", source: "interfaces",
    keyExchange: "hybrid", group: "X25519MLKEM768", risk: "safe", riskReason: SAFE,
    seenBy: [{ name: "genesis-1", flows: 12, ago: 10 }, { name: "genesis-2", flows: 12, ago: 11 }], firstSeen: "2026-09-02T08:10:00Z",
    why: "The key exchange used X25519MLKEM768 (ML-KEM-768, FIPS 203).",
    evidence: tls13(MODERN, ["X25519MLKEM768", "x25519"], "X25519MLKEM768", AES128, ["ntske/1"]),
    acceptsClassical: true, bytes: [0.02 * MIB, 0.05 * MIB],
  },
  {
    realm: "g", server: "api.snapcraft.io", port: 443, transport: "tcp", protocol: "tls", tlsVersion: "TLS 1.3", application: "snapd", source: "interfaces",
    keyExchange: "classical", group: "x25519", risk: "high", riskReason: HIGH, blocker: "client",
    seenBy: [{ name: "genesis-3", flows: 6, ago: 33 }], firstSeen: "2026-09-03T08:30:00Z",
    why: "The client offered no post-quantum group, so the server chose x25519, which is quantum-vulnerable. The client must change.",
    evidence: tls13(["x25519", "secp256r1", "secp384r1"], ["x25519"], "x25519", AES128, ["h2"]),
    acceptsClassical: true, bytes: [0.2 * MIB, 2.1 * MIB],
  },

  // field: the uplink and one laptop observe; the rest have been off the network.
  toGuardian("field", "conflux", [{ name: "uplink-1", flows: 24, ago: 6 }, { name: "rugged-01", flows: 9, ago: 140 }]),
  toGuardian("field", "anchord", [{ name: "uplink-1", flows: 1440, ago: 1 }, { name: "rugged-01", flows: 610, ago: 138 }]),
  {
    realm: "field", server: "connectivity-check.ubuntu.com", port: 80, transport: "tcp", protocol: null, tlsVersion: null, application: "NetworkManager", source: "interfaces",
    keyExchange: "none", group: null, risk: "none", riskReason: "No cryptographic protocol",
    seenBy: [{ name: "rugged-01", flows: 30, ago: 141 }], firstSeen: "2026-09-12T06:00:00Z",
    why: "This traffic carries no cryptographic protocol, so there is no key exchange to assess.",
    evidence: { "network.protocol.name": "http" },
    acceptsClassical: null, bytes: [0.01 * MIB, 0.01 * MIB],
  },
  {
    realm: "field", server: "mail.example.gov", port: 443, transport: "tcp", protocol: "tls", tlsVersion: "TLS 1.2", application: "thunderbird", source: "interfaces",
    keyExchange: "classical", group: "x25519", risk: "high", riskReason: HIGH, blocker: "server",
    seenBy: [{ name: "rugged-01", flows: 11, ago: 150 }], firstSeen: "2026-09-12T06:10:00Z",
    why: "The client offered ML-KEM-768, but the server chose x25519, which is quantum-vulnerable. The server must change.",
    evidence: tlsOld("1.2", MODERN, "TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384", "x25519"),
    acceptsClassical: true, bytes: [1.2 * MIB, 18 * MIB],
  },
  {
    realm: "field", server: "10.30.0.1", port: 22, transport: "tcp", protocol: "ssh", tlsVersion: null, application: "ssh", source: "overlay", peer: "uplink-1",
    keyExchange: "hybrid", group: "mlkem768x25519-sha256", risk: "safe", riskReason: SAFE,
    seenBy: [{ name: "rugged-01", flows: 3, ago: 160 }], firstSeen: "2026-09-14T07:00:00Z",
    why: "The key exchange used mlkem768x25519-sha256 (ML-KEM-768, FIPS 203).",
    evidence: ssh("mlkem768x25519-sha256", SSH_PQ),
    acceptsClassical: false, bytes: [0.1 * MIB, 0.4 * MIB],
  },
  // WireGuard agrees x25519 alone: no end can be upgraded, so the tunnel is replaced.
  {
    realm: "field", server: "vpn.partner.example.net", port: 51820, transport: "udp", protocol: "wireguard", tlsVersion: null, application: "wireguard-go", source: "interfaces",
    keyExchange: "classical", group: "x25519", risk: "high", riskReason: HIGH, blocker: "replace",
    seenBy: [{ name: "rugged-01", flows: 18, ago: 144 }], firstSeen: "2026-09-12T06:20:00Z",
    why: "WireGuard derives its keys from x25519 alone and cannot negotiate anything else, so neither end can be upgraded to post-quantum. Move this tunnel to VeilNet.",
    evidence: {},
    acceptsClassical: true, bytes: [6.4 * MIB, 22 * MIB],
  },
  // SQL Server encrypts inside its own packets, where the observer does not read.
  {
    realm: "field", server: "10.30.0.20", port: 1433, transport: "tcp", protocol: null, tlsVersion: null, application: "sqlcmd", source: "interfaces",
    keyExchange: "unknown", group: null, risk: "unassessed", riskReason: "Encryption the observer cannot read",
    seenBy: [{ name: "rugged-01", flows: 7, ago: 146 }], firstSeen: "2026-09-13T08:00:00Z",
    why: "SQL Server encrypts with its own protocol, which the observer cannot read, so its key exchange cannot be assessed. Check the server's encryption settings by hand.",
    evidence: { "network.protocol.name": "mssql" },
    acceptsClassical: null, bytes: [0.3 * MIB, 1.6 * MIB],
  },
  // Modbus/TCP carries no cryptography at all.
  {
    realm: "field", server: "10.30.0.60", port: 502, transport: "tcp", protocol: null, tlsVersion: null, application: "scada-hmi", source: "interfaces",
    keyExchange: "none", group: null, risk: "none", riskReason: "No cryptographic protocol",
    seenBy: [{ name: "rugged-01", flows: 240, ago: 142 }], firstSeen: "2026-09-12T06:30:00Z",
    why: "This traffic carries no cryptographic protocol, so there is no key exchange to assess.",
    evidence: { "network.protocol.name": "modbus" },
    acceptsClassical: null, bytes: [0.4 * MIB, 0.9 * MIB],
  },
  // lab: bench-1 and bench-2 observe and have sent nothing; bench-3 does not observe.
]

/**
 * The conflux release this fixture guardian runs and serves: the seven
 * platforms a conflux release builds, at the sizes a real build has.
 */
const build = (os: string, arch: string, bytes: number, head: string, tail: string) => {
  const name = `conflux-${os}-${arch}${os === "windows" ? ".exe" : ""}`
  const middle = Array.from(h32(name, 24), (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("")
  return { name, os, arch, bytes, sha256: `${head}${middle}${tail}` }
}

export const CONFLUX: ApiConflux = {
  channel: "latest",
  tag: "latest",
  commit: "cd4a1fb93e0c51d2a7f4be6018c3d9a5f20e7b44",
  publishedAt: "2026-09-19T14:02:00Z",
  pin: h32("genesis", 64),
  binaries: [
    { name: "conflux-linux-amd64", os: "linux", arch: "amd64", bytes: 60_338_336, sha256: "824de67a958a7b6df9b46172063b4691c5f0d2f65b03e22d2467de04511df660" },
    build("linux", "arm64", 55_784_571, "b4c99908", "ffbc4a36"),
    build("darwin", "arm64", 57_986_253, "4e20ab9c", "e399c5b7"),
    build("windows", "amd64", 61_656_268, "729b99a0", "bd9e77c3"),
    build("windows", "arm64", 56_204_492, "7ea0d0df", "82df0413"),
    build("freebsd", "amd64", 59_454_259, "9c69f25c", "9a6dfb73"),
    build("openbsd", "amd64", 59_244_544, "fd9927f4", "c6083695"),
  ],
  status: {
    channel: "latest",
    source: "image",
    tag: "latest",
    commit: "cd4a1fb93e0c51d2a7f4be6018c3d9a5f20e7b44",
    publishedAt: "2026-09-19T14:02:00Z",
    updates: true,
    checkedAt: "2026-09-23T05:12:00Z",
    updatedAt: null,
    refused: {
      tag: "latest",
      commit: "e81c0d27a9b3f6c4d2e15a8b70f9c3e6a1d4b582",
      reason: "pinned to another genesis",
      at: "2026-09-23T05:12:00Z",
    },
    lastError: null,
  },
}