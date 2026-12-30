/**
 * The API's shapes, turned into what the console renders. One path for both
 * modes: the fixture API answers in the API's shapes too.
 */
import type { ApiGuardian, ApiHealth, ApiNode, ApiRealm, ApiRenewal, ApiTelemetry } from "./api-types"
import { ago, uptime } from "./format"
import {
  REACHABILITY,
  ROLE_LADDER,
  type ConfluxNode,
  type Deployment,
  type MetricsStore,
  type NodeTelemetry,
  type OverlayRealm,
  type Powers,
  type RenewalRecord,
  type Role,
  type SectionCapabilities,
  type SectionCapability,
} from "./types"

/** What the server knows about this deployment that no API route reports. */
export interface DeploymentSettings {
  appUrl: string
  apiUrl: string
  host: string
  identityMode: Deployment["identityMode"]
  profile: Deployment["profile"]
  keycloakUrl: string
  otlpEndpoint: string
  bindAddr: string
  tls: Deployment["tls"]
  nodeBase: string
  ingress: Deployment["ingress"]
}

/** Whether a single section capability is enabled by a delegation's powers. */
export function sectionCapEnabled(powers: Powers | null | undefined, cap: SectionCapability): boolean {
  if (!powers) return true
  if (cap === "discovery") return Boolean(powers.discovery)
  if (cap === "defense") return Boolean(powers.defense)
  if (cap === "network") return Boolean(powers.protect)
  return Boolean(powers.data || powers.dataNode)
}

/** Derives all four capability-gated section states from a delegation's powers. */
export function sectionCapsOf(powers: Powers | null | undefined, adopted = true): SectionCapabilities {
  if (!adopted || !powers) {
    return { discovery: true, defense: true, network: true, data: true }
  }
  return {
    discovery: sectionCapEnabled(powers, "discovery"),
    defense: sectionCapEnabled(powers, "defense"),
    network: sectionCapEnabled(powers, "network"),
    data: sectionCapEnabled(powers, "data"),
  }
}

/** The highest Keycloak realm role a token carries; the roles are cumulative. */
export function highestRole(roles: string[]): Role | undefined {
  return ROLE_LADDER.find((r) => roles.includes(r.id))?.role
}

export function realmFromApi(r: ApiRealm): OverlayRealm {
  return {
    id: r.id,
    parent: r.parentRealmId,
    name: r.name,
    depth: r.depth,
    cidr: r.cidr,
    notAfter: r.notAfter,
    anchorRealmId: r.realmId,
    createdBy: r.createdBy,
    createdAt: r.createdAt,
    desc: r.description,
    status: r.status === "archived" ? "archived" : "active",
    archivedAt: r.archivedAt ?? undefined,
  }
}

/** Taints are sealed and never come back from the API. */
export function nodeFromApi(n: ApiNode): ConfluxNode {
  return {
    id: n.id,
    realm: n.realmId,
    name: n.name,
    address: n.address,
    publicAddr: n.publicAddr,
    gateway: n.gateway ?? false,
    exit: n.exit ?? false,
    observer: n.observer ?? false,
    dataNode: n.dataNode ?? false,
    defense: n.defense ?? false,
    dataZone: n.dataZone ?? null,
    dataS3Endpoint: n.dataS3Endpoint ?? null,
    dataMaxSize: n.dataMaxSize ?? null,
    overlayIpv6: n.overlayIpv6 ?? null,
    hasSavedS3Credentials: n.hasSavedS3Credentials ?? false,
    dataS3AccessKeyId: n.dataS3AccessKeyId ?? null,
    fallback: n.fallback ?? null,
    taints: null,
    anchor: n.anchorId,
    notAfter: n.notAfter,
    lastRenewed: n.lastRenewedAt,
    status: n.status === "revoked" ? "revoked" : "active",
    issuedBy: n.issuedBy,
    issuedAt: n.issuedAt,
    desc: n.description,
    exports: n.exports,
    flows: n.flows,
    revokedAt: n.revokedAt,
    revokedBy: n.revokedBy,
    owner: n.owner,
  }
}

export function renewalFromApi(nodeId: string, r: ApiRenewal): RenewalRecord {
  return {
    at: r.at,
    nodeId,
    outcome: r.outcome === "refused" ? "refused" : "renewed",
    reason: r.reason ?? "",
    source: r.sourceAddr ?? "",
    anchor: r.presentedAnchorId ?? "",
  }
}

export function telemetryFromApi(n: ApiNode, t: ApiTelemetry): NodeTelemetry {
  if (n.status === "revoked") return { silent: true, why: "revoked" }
  if (!t.reporting) {
    const detail = t.inBand.failure ?? undefined
    // "Export off" only when nothing asks it in-band either: the admin node reads
    // a node whatever its export block says.
    if (!n.exports && !t.inBand.askedAt) return { silent: true, why: "export off" }
    return { silent: true, why: t.lastSeen ? "not heard from" : "never reported", detail }
  }
  return {
    silent: false,
    source: t.source === "in-band" ? "in-band" : "otlp",
    last: ago(t.lastSeen),
    uptime: t.uptimeSeconds === null ? null : uptime(t.uptimeSeconds),
    conn: t.connections ?? 0,
    peers: t.peersKnown ?? 0,
    neigh: t.neighbours ?? 0,
    reach: REACHABILITY[t.reachability ?? 1] ?? "unknown",
    mtu: t.overlayMtuBytes,
    routes: t.routesServed ?? 0,
    relay: t.relayCircuits ?? 0,
  }
}

export function deploymentFrom(
  g: ApiGuardian,
  health: ApiHealth,
  settings: DeploymentSettings,
  metricsStore: MetricsStore
): Deployment {
  return {
    ...settings,
    name: g.guardianName ?? "Guardian",
    guardianId: g.guardianId ?? "—",
    credential: g.adopted ? "adopted" : "not ingested",
    // Degraded only on the API's word: a readiness not yet read, or one that did
    // not come back, says nothing about the signer.
    signer: health.checks.anchord?.status === "down" ? "degraded" : "up",
    upstream: g.renewal === "offline" ? "offline" : g.renewal === "failed" ? "failing" : "online",
    cut: g.cut ?? false,
    metricsStore,
    nodeCredentialDays: g.nodeCredentialDays,
    delegationDays: g.delegationDays,
    renewalLeadDays: g.renewalLeadDays,
    recordRetentionDays: g.recordRetentionDays,
    credentialRefused: g.credentialRefused,
    credentialUnchecked: g.credentialUnchecked,
    pathLen: g.pathLen ?? 0,
    parent: g.parent ?? "—",
    credentialNotAfter: g.notAfter ?? null,
    severedAt: g.severedAt ?? null,
    lastRenewalAt: g.lastRenewalAt ?? null,
    lastRenewalError: g.lastRenewalError ?? null,
    control: g.control ?? "console",
    powers: g.powers ?? null,
    quotas: g.quotas ?? null,
  }
}
