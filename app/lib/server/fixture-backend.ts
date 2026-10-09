/**
 * The fixture fleet as a backend, for a console with no API behind it: the BFF
 * answers the API's paths with the API's shapes from here, so every hook runs
 * its real request against it. One backend per browser session, in memory, so
 * one person's commissions — or one test's — never show up in another's.
 */
import type {
  ApiNode,
  ApiRealm,
  ApiRealmTelemetry,
  ApiRenewal,
  ApiTelemetry,
  CommissionBody,
} from "@/lib/guardian/api-types"
import { DEPLOYMENT, fixtureManifest, makeNode, NODES, REALMS, seedRenewals, telemetryFor, uptimeFor } from "@/lib/guardian/fixtures"
import { DAY, getNow, h32 } from "@/lib/guardian/format"
import { fixtureFlows, fixtureHistory, fixtureHour, fixtureInBand } from "@/lib/server/fixture-telemetry"
import type { ConfluxNode, OverlayRealm } from "@/lib/guardian/types"

const REACH_CODE = { direct: 2, "cone NAT": 3, "symmetric NAT": 4, unknown: 1 } as const

function toApiRealm(r: OverlayRealm): ApiRealm {
  return {
    id: r.id,
    parentRealmId: r.parent,
    depth: r.depth,
    name: r.name,
    description: r.desc,
    realmId: `realm1${h32(r.id, 38)}`,
    rootPublicKey: "",
    notAfter: r.notAfter,
    pathLen: r.depth === 0 ? DEPLOYMENT.pathLen : 0,
    cidr: r.cidr,
    status: r.status ?? "active",
    createdBy: r.createdBy,
    createdAt: r.createdAt,
    archivedAt: r.archivedAt ?? null,
  }
}

function toApiNode(n: ConfluxNode, realms: ApiRealm[]): ApiNode {
  return {
    id: n.id,
    realmId: n.realm,
    name: n.name,
    description: n.desc,
    anchorId: n.anchor,
    role: realms.find((r) => r.id === n.realm)?.depth === 0 ? "genesis" : "member",
    publicAddr: n.publicAddr,
    address: n.address,
    notAfter: n.notAfter,
    exports: n.exports,
    flows: n.flows,
    status: n.status,
    issuedBy: n.issuedBy,
    issuedAt: n.issuedAt,
    revokedBy: n.revokedBy,
    revokedAt: n.revokedAt,
    lastRenewedAt: n.lastRenewed,
  }
}

const silent = (): ApiTelemetry => ({
  reporting: false,
  lastSeen: null,
  connections: null,
  peersKnown: null,
  neighbours: null,
  reachability: null,
  overlayMtuBytes: null,
  routesServed: null,
  relayCircuits: null,
  source: null,
  uptimeSeconds: null,
  inBand: { askedAt: null, failure: null },
  otlpLastSeen: null,
})

/** The shape of a node the fixture telemetry is computed from. */
const asConflux = (n: ApiNode): ConfluxNode => ({
  ...makeNode(n.realmId, n.name, n.address),
  id: n.id,
  anchor: n.anchorId,
  publicAddr: n.publicAddr,
  notAfter: n.notAfter,
  lastRenewed: n.lastRenewedAt,
  status: n.status === "revoked" ? "revoked" : "active",
  exports: n.exports,
  flows: n.flows,
})

function toApiTelemetry(n: ApiNode): ApiTelemetry {
  const node = asConflux(n)
  const t = telemetryFor(node)
  const asked = { askedAt: new Date(getNow() - 12_000).toISOString(), failure: null }
  if (t.silent) {
    // "Not heard from" is a node that reported once; the rest never have.
    const inBand = { ...asked, failure: t.detail ?? null }
    return t.why === "not heard from"
      ? { ...silent(), lastSeen: n.lastRenewedAt, inBand }
      : { ...silent(), inBand: t.why === "revoked" ? silent().inBand : inBand }
  }
  const lastSeen = new Date(getNow() - Number.parseInt(t.last, 10) * 1000).toISOString()
  return {
    reporting: true,
    lastSeen,
    source: t.source,
    uptimeSeconds: uptimeFor(node),
    inBand: asked,
    otlpLastSeen: n.exports ? lastSeen : null,
    connections: t.conn,
    peersKnown: t.peers,
    neighbours: t.neigh,
    reachability: REACH_CODE[t.reach],
    overlayMtuBytes: t.mtu,
    routesServed: t.routes,
    relayCircuits: t.relay,
  }
}

class Refusal extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

export type FixtureBackend = (method: string, path: string, query: URLSearchParams, body: unknown) => { status: number; body: unknown }

function createFixtureBackend(): FixtureBackend {
  let realms = REALMS.map(toApiRealm)
  let nodes = NODES.map((n) => toApiNode(n, realms))
  const renewals = seedRenewals(NODES)
  const stamp = () => new Date(getNow()).toISOString()

  const realmOf = (id: string) => {
    const r = realms.find((x) => x.id === id)
    if (!r) throw new Refusal(404, "Realm not found")
    return r
  }
  const nodeOf = (id: string) => {
    const n = nodes.find((x) => x.id === id)
    if (!n) throw new Refusal(404, "Node not found")
    return n
  }

  function route(method: string, path: string, query: URLSearchParams, body: unknown): unknown {
    const [a, id, b, nodeId, c] = path.split("/").filter(Boolean)

    if (method === "GET" && a === "guardian" && !id) {
      return {
        adopted: DEPLOYMENT.credential === "adopted",
        guardianId: DEPLOYMENT.guardianId,
        guardianName: DEPLOYMENT.name,
        tier: DEPLOYMENT.tier,
        realmId: realms.find((r) => r.depth === 0)?.realmId,
        parent: DEPLOYMENT.parent,
        pathLen: DEPLOYMENT.pathLen,
        notAfter: DEPLOYMENT.credentialNotAfter ?? undefined,
        severedAt: DEPLOYMENT.severedAt,
        lastRenewalAt: DEPLOYMENT.lastRenewalAt,
        lastRenewalError: DEPLOYMENT.lastRenewalError,
      }
    }

    if (method === "GET" && a === "health" && id === "ready") {
      const up = DEPLOYMENT.signer === "up"
      return {
        status: up ? "up" : "down",
        checks: { database: { status: "up", latencyMs: 3 }, jwks: { status: "up", latencyMs: 14 }, anchord: { status: up ? "up" : "down" } },
      }
    }

    if (a !== "realms") throw new Refusal(404, "Not an operator route.")

    // /realms
    if (!id) {
      if (method === "GET") return realms.filter((r) => r.status === (query.get("status") ?? "active"))
      if (method === "POST") {
        const input = body as { name: string; cidr: string; description?: string }
        // A name frees up when its sub-realm is archived; the id never does.
        const taken = new Set(realms.map((r) => r.id))
        let newId = input.name
        for (let i = 2; taken.has(newId); i++) newId = `${input.name}-${i}`
        const at = getNow()
        const realm: ApiRealm = {
          id: newId,
          parentRealmId: realms.find((r) => r.depth === 0)?.id ?? null,
          depth: 1,
          name: input.name,
          description: input.description || "No description.",
          realmId: `realm1${h32(newId, 38)}`,
          rootPublicKey: "",
          notAfter: new Date(at + 90 * DAY).toISOString(),
          pathLen: 0,
          cidr: input.cidr,
          status: "active",
          createdBy: "r.okafor",
          createdAt: new Date(at).toISOString(),
          archivedAt: null,
        }
        realms = [...realms, realm]
        return realm
      }
    }

    // /realms/:id
    if (id && !b) {
      const realm = realmOf(id)
      if (method === "GET") return realm
      if (method === "PATCH") {
        const input = body as { name?: string; description?: string }
        const next = { ...realm, name: input.name ?? realm.name, description: input.description ?? realm.description }
        realms = realms.map((r) => (r.id === id ? next : r))
        return next
      }
      if (method === "DELETE") {
        const next = { ...realm, status: "archived", archivedAt: stamp() }
        realms = realms.map((r) => (r.id === id ? next : r))
        return next
      }
    }

    // /realms/:id/telemetry/hour
    if (id && b === "telemetry" && nodeId === "hour" && method === "GET") {
      return fixtureHour(nodes.filter((n) => n.realmId === id && n.status === "active").map(asConflux), DEPLOYMENT.metricsStore)
    }

    // /realms/:id/telemetry
    if (id && b === "telemetry" && method === "GET") {
      // In-band figures stand on their own: the store being down or absent
      // changes what the OTLP side says, not whether the route answers.
      const here = nodes.filter((n) => n.realmId === id && n.status === "active")
      const out: ApiRealmTelemetry = {
        prometheus: DEPLOYMENT.metricsStore,
        inBand: { state: "running", reason: null },
        nodes: here.map((node) => {
          const t = toApiTelemetry(node)
          return { node, telemetry: DEPLOYMENT.metricsStore === "ok" ? t : { ...t, otlpLastSeen: null } }
        }),
      }
      return out
    }

    // /realms/:id/nodes
    if (id && b === "nodes" && !nodeId) {
      const realm = realmOf(id)
      if (method === "GET") return nodes.filter((n) => n.realmId === id)
      if (method === "POST") {
        const input = body as CommissionBody
        const at = getNow()
        // Like the API: with no address asked for, the lowest free one in the range.
        const taken = new Set(nodes.filter((n) => n.realmId === id && n.address).map((n) => n.address))
        const prefix = realm.cidr.split("/")[0].split(".").slice(0, 3).join(".")
        let host = 1
        while (taken.has(`${prefix}.${host}`)) host++
        const made = {
          ...makeNode(id, input.name, input.address ?? `${prefix}.${host}`, {
            pub: input.publicAddr ?? null,
            taints: input.taints ?? [],
            na: new Date(at + DEPLOYMENT.nodeCredentialDays * DAY).toISOString(),
            lr: null,
            ia: new Date(at).toISOString(),
            by: "r.okafor",
            ex: true,
            desc: input.description ?? "",
          }),
          flows: input.flows !== false,
          id: `n-${id}-${input.name}-${nodes.length}`,
        }
        const node = toApiNode(made, realms)
        nodes = [...nodes, node]
        return { node, manifest: fixtureManifest(made, DEPLOYMENT, realm.cidr), renewalUrl: `${DEPLOYMENT.apiUrl}/nodes/${node.id}/credential` }
      }
    }

    // /realms/:id/nodes/:nodeId[/…]
    if (id && b === "nodes" && nodeId) {
      const node = nodeOf(nodeId)
      if (!c && method === "GET") return node
      if (!c && method === "DELETE") {
        const revoked = { ...node, status: "revoked", revokedAt: stamp(), revokedBy: "r.okafor" }
        nodes = nodes.map((n) => (n.id === nodeId ? revoked : n))
        return revoked
      }
      if (c === "manifest" && method === "GET") return { manifest: fixtureManifest(asConflux(node), DEPLOYMENT, realmOf(id).cidr) }
      if (c === "in-band" && method === "GET") return fixtureInBand(asConflux(node))
      if (c === "metrics" && method === "GET") {
        return fixtureHistory(asConflux(node), query.get("range") ?? "1h", DEPLOYMENT.metricsStore)
      }
      if (c === "flows" && method === "GET") {
        return fixtureFlows(asConflux(node), query.get("window") ?? "1h", nodes, DEPLOYMENT.metricsStore)
      }
      if (c === "renewals" && method === "GET") {
        return renewals
          .filter((r) => r.nodeId === nodeId)
          .map<ApiRenewal>((r) => ({ at: r.at, outcome: r.outcome, reason: r.reason || null, sourceAddr: r.source, presentedAnchorId: r.anchor }))
      }
    }

    throw new Refusal(404, `No fixture for ${method} ${path}.`)
  }

  return (method, path, query, body) => {
    try {
      return { status: 200, body: route(method, path, query, body) }
    } catch (e) {
      if (e instanceof Refusal) return { status: e.status, body: { statusCode: e.status, message: e.message } }
      throw e
    }
  }
}

const g = globalThis as unknown as { __guardianFixtures?: Map<string, FixtureBackend> }
const backends = (g.__guardianFixtures ??= new Map())

/** The fixture backend for one browser session, made on first use. The oldest go first past 200. */
export function fixtureBackendFor(sessionId: string): FixtureBackend {
  let backend = backends.get(sessionId)
  if (!backend) {
    if (backends.size >= 200) backends.delete(backends.keys().next().value!)
    backend = createFixtureBackend()
    backends.set(sessionId, backend)
  }
  return backend
}
