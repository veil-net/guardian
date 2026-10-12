/**
 * Fixture data for the console, until the BFF is wired to the API.
 *
 * Shaped after what the API returns so each export can be swapped for a fetch:
 * `DEPLOYMENT` for `GET /guardian` and the deployment's settings, `SESSION` for
 * the token, `REALMS` for `GET /realms`, `NODES` for `GET /realms/:id/nodes`,
 * and the renewal record for `GET /realms/:id/nodes/:id/renewals`.
 *
 * Flip a field on `DEPLOYMENT` or `SESSION` to see the console's other states:
 * a guardian with no realm credential, a stopped signer, a failing upstream,
 * no metrics store, a tier1 chain, a brokered sign-in, a lower role.
 */
import type { ApiAccount, ApiAccountEvent, ApiControlEvent } from "./api-types"
import { DAY, FIXTURE_NOW, h32, ms, p2, seeded, daysLeft, uptime } from "./format"
import type {
  ConfluxNode,
  Deployment,
  NodeTelemetry,
  OverlayRealm,
  RenewalRecord,
  Session,
} from "./types"

const UPSTREAM_FAILING = false

/** When this guardian's own realm credential runs out, by upstream state. */
export const CREDENTIAL_NOT_AFTER = { online: "2026-10-19T00:00:00Z", failing: "2026-10-08T00:00:00Z" } as const
export const CREDENTIAL_LAST_RENEWAL = "2026-09-22T23:10:00Z"
export const CREDENTIAL_ERROR = "renewal with Traveller failed: dial tcp: i/o timeout"
export const PARENT_REALM_ID = `realm1${h32("parent", 12)}…`

export const DEPLOYMENT: Deployment = {
  name: "Northern Command",
  host: "guardian.example.gov",
  appUrl: "https://guardian.example.gov",
  apiUrl: "https://guardian.example.gov",
  guardianId: "grd_7Q2M4K",
  tier: "tier2",
  identityMode: "standalone",
  profile: "us-dod",
  credential: "adopted",
  signer: "up",
  upstream: UPSTREAM_FAILING ? "failing" : "online",
  cut: false,
  metricsStore: "ok",
  nodeCredentialDays: 90,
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
  nodeBase: "node:24-bookworm-slim",
  control: "console",
  powers: { telemetry: true, block: true, taint: true, subnets: true },
}

export const SESSION: Session = {
  role: "admin",
  name: "Rhea Okafor",
  username: "r.okafor",
  initials: "RO",
  sessionEnds: "06:48 UTC",
}


/** The guardian realm is always `g`; everything else is a sub-realm of it. */
export const GUARDIAN_REALM_ID = "g"

export const REALMS: OverlayRealm[] = [
  { id: "g", parent: null, name: "guardian", depth: 0, cidr: "10.0.0.0/24", notAfter: "2026-10-19T00:00:00Z", issued: "2026-09-19T00:00:00Z", createdBy: "setup.sh", createdAt: "2026-06-02T09:12:00Z", desc: "Genesis tier." },
  { id: "office", parent: "g", name: "office", depth: 1, cidr: "10.20.0.0/24", notAfter: "2026-12-18T00:00:00Z", issued: "2026-09-19T00:00:00Z", createdBy: "r.okafor", createdAt: "2026-06-04T14:02:00Z", desc: "HQ workstations and the two site gateways that connect their LAN." },
  { id: "field", parent: "g", name: "field", depth: 1, cidr: "10.30.0.0/22", notAfter: "2026-12-20T00:00:00Z", issued: "2026-09-21T00:00:00Z", createdBy: "r.okafor", createdAt: "2026-06-11T08:40:00Z", desc: "Rugged laptops and the vehicle uplink, often off the network for weeks." },
  { id: "lab", parent: "g", name: "lab", depth: 1, cidr: "10.20.0.0/24", notAfter: "2026-10-01T00:00:00Z", issued: "2026-07-03T00:00:00Z", createdBy: "m.hale", createdAt: "2026-07-02T16:20:00Z", desc: "Test bench. Reuses the office range on purpose." },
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
  ra?: string
  rb?: string
}

export function makeNode(realm: string, name: string, address: string | null, o: NodeOpts = {}): ConfluxNode {
  return {
    id: `n-${name}`,
    realm,
    name,
    address,
    publicAddr: o.pub ?? null,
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
    flows: o.ex !== false,
    revokedAt: o.ra ?? null,
    revokedBy: o.rb ?? null,
  }
}

const N = makeNode

export const NODES: ConfluxNode[] = [
  N("g", "genesis-1", "10.0.0.1", { pub: "guardian.example.gov:4700", na: "2026-10-21T00:00:00Z", lr: "2026-09-21T02:10:00Z", ia: "2026-06-02T09:40:00Z", desc: "Primary bootstrap, colocated with the stack host." }),
  N("g", "genesis-2", "10.0.0.2", { pub: "gen2.example.gov:4700", na: "2026-10-21T00:00:00Z", lr: "2026-09-21T02:12:00Z", ia: "2026-06-02T09:44:00Z", desc: "Second site, separate uplink." }),
  N("g", "genesis-3", "10.0.0.3", { pub: "203.0.113.40:4700", na: "2026-10-20T00:00:00Z", lr: "2026-09-20T03:02:00Z", ia: "2026-06-03T11:00:00Z", desc: "Cloud relay for field units." }),
  N("office", "gateway-1", "10.20.0.1", { na: "2026-10-20T00:00:00Z", desc: "conflux up --subnet 192.168.20.0/24" }),
  N("office", "gateway-2", "10.20.0.50", { na: "2026-10-19T00:00:00Z", desc: "Pinned address — written into the site firewall." }),
  N("office", "ws-ops-01", "10.20.0.5", { na: "2026-10-18T00:00:00Z", lr: "2026-09-18T08:00:00Z" }),
  N("office", "ws-ops-02", "10.20.0.6", { na: "2026-10-18T00:00:00Z", lr: "2026-09-18T08:03:00Z" }),
  N("office", "ws-ops-03", "10.20.0.7", { na: "2026-09-27T00:00:00Z", lr: "2026-08-28T07:50:00Z", desc: "Has not renewed on its timer for 26 days." }),
  N("office", "ws-ops-04", "10.20.0.8", { na: "2026-10-17T00:00:00Z", lr: "2026-09-17T09:31:00Z" }),
  N("field", "uplink-1", "10.30.0.1", { na: "2026-10-21T00:00:00Z", lr: "2026-09-21T12:00:00Z", desc: "Vehicle uplink over --uplink /dev/ttyUSB0:115200." }),
  N("field", "rugged-01", "10.30.0.10", { na: "2026-10-16T00:00:00Z", lr: "2026-09-16T06:20:00Z" }),
  N("field", "rugged-02", "10.30.0.11", { na: "2026-10-12T00:00:00Z", lr: "2026-09-12T15:45:00Z" }),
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
    out.push({ at: "2026-09-22T19:44:00Z", nodeId: bench.id, outcome: "refused", reason: "presented AnchorID does not match the node", source: "192.0.2.77", anchor: `anchor1${h32("imposter", 38)}` })
  }
  return out.sort((a, b) => ms(b.at) - ms(a.at))
}

/** Renewals per hour over the last 24 hours, oldest first, starting at 06:00. */
export const RENEWED_BY_HOUR = [9, 7, 6, 5, 6, 8, 12, 16, 19, 21, 18, 17, 15, 16, 18, 20, 17, 14, 12, 11, 10, 9, 8, 7]
export const REFUSED_BY_HOUR = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 1]

/** How long a fixture node's anchor has been up, seeded by name. */
export const uptimeFor = (n: Pick<ConfluxNode, "name">) =>
  seeded(`${n.name}u`, 1, 20) * 86_400 + seeded(`${n.name}h`, 0, 23) * 3600

/**
 * What a node reports now — in-band from its realm's admin node, which reads a
 * node whatever its export block says — or why it is silent.
 */
export function telemetryFor(n: ConfluxNode): NodeTelemetry {
  if (n.status !== "active") return { silent: true, why: "revoked" }
  if (!n.lastRenewed) return { silent: true, why: "never reported", detail: "no path to it from the admin node" }
  if (daysLeft(n.notAfter) < 0 || n.name === "ws-ops-03")
    return { silent: true, why: "not heard from", detail: "no path to it from the admin node" }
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
    reach: genesis ? "direct" : (["cone NAT", "cone NAT", "symmetric NAT"] as const)[seeded(`${k}r`, 0, 2)],
    mtu: genesis ? 1420 : 1380,
    routes: gateway ? 1 : 0,
    relay: genesis ? seeded(`${k}x`, 6, 31) : 0,
  }
}

/** The four operator roles, highest first, and what each one is for. */
/**
 * The people who may sign in, as `GET /accounts` lists them: the signed-in
 * admin first, one of each tier, one who has not finished signing in, one
 * disabled, and a Keycloak administrator guardian will not touch.
 */
export const ACCOUNTS: ApiAccount[] = [
  { id: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0001", username: "r.okafor", firstName: "Rhea", lastName: "Okafor", email: "r.okafor@agency.gov", enabled: true, role: "guardian-admin", createdAt: "2026-06-02T09:20:00Z", pending: [], federated: false, protected: null, self: true },
  { id: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0002", username: "m.hale", firstName: "Morgan", lastName: "Hale", email: "m.hale@agency.gov", enabled: true, role: "guardian-manager", createdAt: "2026-06-03T11:05:00Z", pending: [], federated: false, protected: null, self: false },
  { id: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0003", username: "s.ibarra", firstName: "Sol", lastName: "Ibarra", email: null, enabled: true, role: "guardian-auditor", createdAt: "2026-07-14T08:30:00Z", pending: [], federated: false, protected: null, self: false },
  { id: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0004", username: "t.nguyen", firstName: "Thi", lastName: "Nguyen", email: "t.nguyen@agency.gov", enabled: true, role: "guardian-user", createdAt: "2026-09-22T15:40:00Z", pending: ["CONFIGURE_TOTP", "UPDATE_PASSWORD"], federated: false, protected: null, self: false },
  { id: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0005", username: "j.wren", firstName: "Jo", lastName: "Wren", email: null, enabled: false, role: "guardian-manager", createdAt: "2026-06-20T10:00:00Z", pending: [], federated: false, protected: null, self: false },
  { id: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0006", username: "kc-break-glass", firstName: "Break", lastName: "Glass", email: null, enabled: true, role: "guardian-admin", createdAt: "2026-06-02T09:15:00Z", pending: [], federated: false, protected: "holds realm-management realm-admin in Keycloak", self: false },
]

/** What admins changed through the console, newest first. */
export const ACCOUNT_EVENTS: ApiAccountEvent[] = [
  { id: "e1", at: "2026-09-22T15:40:00Z", actor: "r.okafor", action: "created", target: "t.nguyen", details: { role: "guardian-user" }, sourceAddr: "10.4.0.12" },
  { id: "e2", at: "2026-09-18T07:02:00Z", actor: "r.okafor", action: "disabled", target: "j.wren", details: {}, sourceAddr: "10.4.0.12" },
  { id: "e3", at: "2026-07-14T08:30:00Z", actor: "r.okafor", action: "created", target: "s.ibarra", details: { role: "guardian-auditor" }, sourceAddr: "10.4.0.12" },
  { id: "e4", at: "2026-07-02T16:05:00Z", actor: "r.okafor", action: "role-changed", target: "m.hale", details: { from: "guardian-auditor", to: "guardian-manager" }, sourceAddr: "10.4.0.17" },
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

export const ROLE_LADDER = [
  { id: "guardian-admin", what: "shapes the overlay realm tree" },
  { id: "guardian-manager", what: "commissions and revokes nodes" },
  { id: "guardian-auditor", what: "reads everything, acts on nothing" },
  { id: "guardian-user", what: "deploys machines it is handed" },
]

/**
 * A stand-in for the manifest the API returns, in its shape
 * (`api/src/conflux-node/conflux-node.manifest.ts`): base64 of the document
 * `conflux enrol` reads.
 */
export function fixtureManifest(n: ConfluxNode, deployment: Deployment, cidr: string) {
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
    taints: n.taints ?? [],
    telemetrySecret: h32(`${n.name}t`, 64),
    renewalUrl: `${deployment.apiUrl}/nodes/${n.id}/credential`,
    renewalAuth: "node-secret",
    renewalSecret: `${n.id}.${h32(`${n.name}b`, 40)}`,
    ...(n.address ? { ipv4: `${n.address}/${cidr.split("/")[1]}` } : {}),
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

/** Everything the console shows, from the fixtures, in the shape the live snapshot has. */
export function fixtureConsoleData() {
  return {
    mode: "fixtures" as const,
    now: FIXTURE_NOW,
    deployment: DEPLOYMENT,
    session: SESSION,
    realms: REALMS,
    nodes: NODES,
    renewals: seedRenewals(NODES),
    telemetry: null,
    renewalsByHour: RENEWED_BY_HOUR.map((renewed, i) => ({
      hour: `${p2((6 + i) % 24)}:00`,
      renewed,
      refused: REFUSED_BY_HOUR[i],
    })),
  }
}
