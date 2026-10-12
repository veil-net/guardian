/**
 * The fixture fleet as a backend, for a console with no API behind it: the BFF
 * answers the API's paths with the API's shapes from here, so every hook runs
 * its real request against it. One backend per browser session, in memory, so
 * one person's commissions — or one test's — never show up in another's.
 */
import type {
  ApiAccount,
  ApiAccountEvent,
  ApiBlock,
  ApiControlEvent,
  ApiNode,
  ApiRealm,
  ApiRealmTelemetry,
  ApiRenewal,
  ApiTelemetry,
  CommissionBody,
  CreateAccountBody,
} from "@/lib/guardian/api-types"
import {
  ACCOUNT_EVENTS,
  ACCOUNTS,
  adminNodeOf,
  BLOCKS,
  CONTROL_EVENTS,
  DEPLOYMENT,
  FIXTURE_TEMPORARY_PASSWORD,
  fixtureManifest,
  makeNode,
  NODES,
  REALMS,
  SESSION,
  seedRenewals,
  telemetryFor,
  uptimeFor,
} from "@/lib/guardian/fixtures"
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

/** A fixture record as the API answers it: the realm it is filed under is the route's, not a field. */
function withoutRealm<T extends { realm: string }>(record: T): Omit<T, "realm"> {
  const out: Partial<T> = { ...record }
  delete out.realm
  return out as Omit<T, "realm">
}

export type FixtureBackend = (method: string, path: string, query: URLSearchParams, body: unknown) => { status: number; body: unknown }

function createFixtureBackend(): FixtureBackend {
  let realms = REALMS.map(toApiRealm)
  let nodes = NODES.map((n) => toApiNode(n, realms))
  const renewals = seedRenewals(NODES)
  const stamp = () => new Date(getNow()).toISOString()
  const accounts: ApiAccount[] = ACCOUNTS.map((a) => ({ ...a, pending: [...a.pending] }))
  const accountEvents: ApiAccountEvent[] = ACCOUNT_EVENTS.map((e) => ({ ...e }))
  // The blocks each realm's admin node holds, and the record of who did what.
  let blocks: (ApiBlock & { realm: string })[] = BLOCKS.map((b) => {
    const node = nodes.find((n) => n.name === b.node && n.realmId === b.realm)!
    return {
      realm: b.realm,
      anchorId: node.anchorId,
      nodeId: node.id,
      nodeName: node.name,
      issuer: adminNodeOf(b.realm),
      since: b.since,
      until: b.until,
      reason: b.reason,
    }
  })
  const controlEvents: (ApiControlEvent & { realm: string })[] = CONTROL_EVENTS.map((e) => ({ ...e, details: { ...e.details } }))
  const me = accounts.find((a) => a.self)!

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
        control: DEPLOYMENT.control,
        powers: DEPLOYMENT.powers,
      }
    }

    if (method === "GET" && a === "health" && id === "ready") {
      const up = DEPLOYMENT.signer === "up"
      return {
        status: up ? "up" : "down",
        checks: { database: { status: "up", latencyMs: 3 }, jwks: { status: "up", latencyMs: 14 }, anchord: { status: up ? "up" : "down" } },
      }
    }

    if (method === "GET" && a === "auth" && id === "me") {
      const ladder = ["admin", "manager", "auditor", "user"]
      return {
        subject: me.id,
        username: SESSION.username,
        roles: ladder.slice(ladder.indexOf(SESSION.role)).map((r) => `guardian-${r}`),
      }
    }

    if (a === "accounts") return accountsRoute(method, id, b, query, body)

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

    // /realms/:id/blocks: what the realm's admin node holds in force.
    if (id && b === "blocks" && !nodeId && method === "GET") {
      realmOf(id)
      return blocks.filter((x) => x.realm === id).map(withoutRealm)
    }

    // /realms/:id/control-events: the realm's record, newest first.
    if (id && b === "control-events" && !nodeId && method === "GET") {
      realmOf(id)
      return controlEvents
        .filter((e) => e.realm === id)
        .slice(0, Number(query.get("limit") ?? 100))
        .map(withoutRealm)
    }

    // /realms/:id/telemetry/hour
    if (id && b === "renewals" && !nodeId && method === "GET") {
      realmOf(id)
      const inRealm = new Set(nodes.filter((n) => n.realmId === id).map((n) => n.id))
      return renewals
        .filter((r) => inRealm.has(r.nodeId))
        .map((r) => ({ nodeId: r.nodeId, at: r.at, outcome: r.outcome, reason: r.reason || null, sourceAddr: r.source, presentedAnchorId: r.anchor }))
    }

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
      if (c === "block") {
        // Held to the API's rules: a reason, at most 256 bytes as anchor carries
        // it, and an unblock of something not blocked is refused.
        if (node.realmId !== id) throw new Refusal(404, "Node not found")
        const reached = Math.max(0, nodes.filter((n) => n.realmId === id && n.status === "active" && n.id !== node.id).length)
        const record = (action: ApiControlEvent["action"], details: Record<string, unknown>) =>
          controlEvents.unshift({
            id: `c${controlEvents.length + 1}`,
            realm: id,
            at: stamp(),
            actor: SESSION.username,
            nodeId: node.id,
            action,
            outcome: "done",
            details,
            message: null,
            sourceAddr: "10.4.0.12",
          })
        if (method === "POST") {
          const input = body as { reason?: string; notAfter?: string | null }
          const reason = (input.reason ?? "").trim()
          if (!reason) throw new Refusal(400, "reason must be longer than or equal to 1 characters")
          if (new TextEncoder().encode(reason).length > 256) throw new Refusal(400, "reason must be at most 256 bytes of UTF-8")
          const until = input.notAfter ?? null
          blocks = [
            ...blocks.filter((x) => x.anchorId !== node.anchorId),
            { realm: id, anchorId: node.anchorId, nodeId: node.id, nodeName: node.name, issuer: adminNodeOf(id), since: stamp(), until, reason },
          ]
          record("blocked", { reason, notAfter: until, reached })
          return { nodeId: node.id, anchorId: node.anchorId, reason, until, reached }
        }
        if (method === "DELETE") {
          if (!blocks.some((x) => x.anchorId === node.anchorId))
            throw new Refusal(409, `anchor: the block was refused: ${node.name} is not blocked`)
          blocks = blocks.filter((x) => x.anchorId !== node.anchorId)
          record("unblocked", { reached })
          return { nodeId: node.id, reached }
        }
      }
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

  /** `/accounts`, held to the API's rules: the admin's own account, protected ones, the last admin, brokered. */
  function accountsRoute(method: string, id: string | undefined, b: string | undefined, query: URLSearchParams, body: unknown): unknown {
    const brokered = DEPLOYMENT.identityMode === "brokered"
    const record = (action: ApiAccountEvent["action"], target: string, details: ApiAccountEvent["details"] = {}) =>
      accountEvents.unshift({ id: `e${accountEvents.length + 1}`, at: stamp(), actor: me.username, action, target, details, sourceAddr: "10.4.0.12" })
    const standaloneOnly = () => {
      if (brokered)
        throw new Refusal(409, "Accounts are not changed here: in brokered mode the agency identity provider holds them.")
    }
    const target = (accountId: string) => {
      const acct = accounts.find((x) => x.id === accountId)
      if (!acct) throw new Refusal(404, "There is no such account")
      if (acct.self)
        throw new Refusal(409, "That is your own account. Another admin changes it, so nobody can lock themselves out or promote themselves.")
      if (acct.protected) throw new Refusal(409, `${acct.username} ${acct.protected}, so guardian leaves it alone. Change it in Keycloak.`)
      return acct
    }
    const keepAnAdmin = (acct: ApiAccount) => {
      if (acct.role === "guardian-admin" && acct.enabled && !accounts.some((x) => x !== acct && x.enabled && x.role === "guardian-admin"))
        throw new Refusal(409, "That would leave no enabled guardian admin. Make another admin first.")
    }

    if (!id) {
      if (method === "GET") return { mode: DEPLOYMENT.identityMode, accounts }
      if (method === "POST") {
        standaloneOnly()
        const req = body as CreateAccountBody
        if (!/^[a-z0-9][a-z0-9._-]{1,62}$/.test(req.username)) throw new Refusal(400, "username is not one guardian makes")
        if (accounts.some((x) => x.username === req.username)) throw new Refusal(409, `An account named ${req.username} already exists`)
        const account: ApiAccount = {
          id: `0b0f1c55-1a51-4d7e-9a0b-${h32(req.username, 12)}`,
          username: req.username,
          firstName: req.firstName,
          lastName: req.lastName,
          email: req.email ?? null,
          enabled: true,
          role: req.role,
          createdAt: stamp(),
          pending: ["CONFIGURE_TOTP", "UPDATE_PASSWORD"],
          federated: false,
          protected: null,
          self: false,
        }
        accounts.push(account)
        record("created", account.username, { role: account.role })
        return { account, temporaryPassword: FIXTURE_TEMPORARY_PASSWORD }
      }
    }

    if (id === "events" && method === "GET") return accountEvents.slice(0, Number(query.get("limit") ?? 100))

    if (id && !b) {
      const acct = target(id)
      if (method === "PATCH") {
        const change = body as { role?: ApiAccount["role"]; enabled?: boolean }
        if (change.role !== undefined && change.role !== acct.role) {
          standaloneOnly()
          if (change.role !== "guardian-admin") keepAnAdmin(acct)
          record("role-changed", acct.username, { from: acct.role, to: change.role })
          acct.role = change.role
        }
        if (change.enabled !== undefined && change.enabled !== acct.enabled) {
          if (brokered && !acct.federated) throw new Refusal(409, `${acct.username} is a local account in a brokered deployment`)
          if (!change.enabled) keepAnAdmin(acct)
          acct.enabled = change.enabled
          record(change.enabled ? "enabled" : "disabled", acct.username)
        }
        return acct
      }
      if (method === "DELETE") {
        standaloneOnly()
        keepAnAdmin(acct)
        accounts.splice(accounts.indexOf(acct), 1)
        record("deleted", acct.username, { role: acct.role })
        return null
      }
    }

    if (id && b === "password" && method === "POST") {
      standaloneOnly()
      const acct = target(id)
      if (!acct.pending.includes("UPDATE_PASSWORD")) acct.pending.push("UPDATE_PASSWORD")
      record("password-reset", acct.username)
      return { temporaryPassword: FIXTURE_TEMPORARY_PASSWORD }
    }
    if (id && b === "sign-out" && method === "POST") {
      record("signed-out", target(id).username)
      return null
    }

    throw new Refusal(404, `No fixture for ${method} /accounts.`)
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
