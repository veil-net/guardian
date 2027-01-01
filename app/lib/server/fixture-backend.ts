/**
 * The fixture fleet as a backend, for a console with no API behind it: the BFF
 * answers the API's paths with the API's shapes from here, so every hook runs
 * its real request against it. One backend per browser session, in memory, so
 * one person's commissions — or one test's — never show up in another's.
 */
import { fixtureCsv, fixtureCsvName, fixturePage } from "@/lib/server/fixture-paging"
import { isIPv4 } from "node:net"
import { createFixtureData } from "@/lib/server/fixture-data"
import { createFixtureS3 } from "@/lib/server/fixture-s3"
import { fixtureOverlayIpv6 } from "@/lib/server/overlay-ipv6"
import { createFixtureIdp, type IdpProvenanceResolver } from "@/lib/server/fixture-idp"
import { createFixturePolicies } from "@/lib/server/fixture-policies"
import { FIXTURE_NOW } from "@/lib/guardian/format"
import { ANCHOR_ID, GRANT_ID_PRINTABLE, isValidCidr, MAX_WIRE_TIME_MS, parseIpv6Groups, SAFE_BINDING_ID } from "@/lib/guardian/control"
import { computeBindingTtl } from "@/lib/guardian/policies"
import { TAINT } from "@/lib/guardian/taints"
import type {
  ApiDefenceBinding,
  ApiDefenceCatchesData,
  ApiDefenceOverviewData,
  ApiDefenceProtectionsData,
  DefenceMechanism,
  NodeHostDefenseMetrics,
} from "@/hooks/use-defence"
import type {
  ApiAccount,
  ApiAccountEvent,
  ApiBlock,
  ApiCertificate,
  ApiCompartments,
  ApiControlEvent,
  ApiEndpoint,
  ApiNode,
  ApiOwnerEntry,
  ApiQuarantine,
  ApiRealm,
  ApiRealmCompartments,
  ApiRealmFlow,
  ApiRealmMember,
  ApiRealmTelemetry,
  ApiServiceAccount,
  ApiServiceAccountEvent,
  ApiStackChecklistRecord,
  ApiSubnets,
  ApiTelemetry,
  CommissionBody,
  CreateAccountBody,
  CreateServiceAccountBody,
  ProvisionScopedAccountBody,
  StackChecklistKey,
  UpdateServiceAccountBody,
} from "@/lib/guardian/api-types"
import { DEFAULT_GENESIS_FALLBACK, strictFallbackProblem } from "@/lib/guardian/fallback"
import {
  SERVICE_ACCOUNT_RESOURCE_CATALOGUE,
  SERVICE_ACCOUNT_SCOPES,
  SLUG_ID,
  type AccountRealmScope,
  type NodeFallback,
} from "@/lib/guardian/types"
import {
  ACCOUNT_EVENTS,
  ACCOUNTS,
  adminNodeOf,
  BLOCKS,
  CONFLUX,
  CONTROL_EVENTS,
  DEPLOYMENT,
  FIXTURE_AGENT_ID,
  FIXTURE_TEMPORARY_PASSWORD,
  fixtureControlManifest,
  fixtureManifest,
  fixtureRole,
  makeNode,
  NODES,
  REALM_MEMBERS,
  REALMS,
  SCOPED_MANAGER_SESSION,
  SERVICE_ACCOUNTS,
  SESSION,
  seedRenewals,
  telemetryFor,
  uptimeFor,
} from "@/lib/guardian/fixtures"
import { lowestFree } from "@/lib/guardian/address"
import { slug } from "@/lib/guardian/exports"
import { DAY, getNow, h32 } from "@/lib/guardian/format"
import { taintsProblem } from "@/lib/guardian/taints"
import {
  fixtureInventory,
  fixtureAllRealmsCbom,
  fixtureInventoryCbom,
  fixtureInventoryCsv,
  fixtureInventoryMachines,
  fixtureInventoryPlan,
  fixtureInventoryService,
  inventoryQuery,
  type Attachment,
} from "@/lib/server/fixture-inventory"
import { fixtureReport } from "@/lib/server/fixture-report"
import { fixtureAgentPlan, fixtureNarrative } from "@/lib/server/fixture-plan-agent"
import { createFixtureAgents, MANAGER_DELEGATES } from "@/lib/server/fixture-agent"
import { createFixtureFindings, expectObject, intBounds, isIgnoredByValidationPipe, onlyKnown } from "@/lib/server/fixture-findings"
import { FixtureRefusal, NO_CONTENT } from "@/lib/server/fixture-refusal"
import { AuditFile, createFixtureAudit, type FixtureCaller } from "@/lib/server/fixture-audit"
import { createFixturePki, PkiFile } from "@/lib/server/fixture-certificates"
import { fixtureFlows, fixtureHistory, fixtureHour, fixtureInBand, fixtureSeries, REACH_CODE } from "@/lib/server/fixture-telemetry"
import { ROLE_LADDER, type ConfluxNode, type OverlayRealm, type Role } from "@/lib/guardian/types"

function toApiRealm(r: Omit<OverlayRealm, "anchorRealmId">): ApiRealm {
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
    gateway: n.gateway,
    exit: n.exit,
    observer: n.observer,
    dataNode: n.dataNode ?? false,
    defense: n.defense ?? false,
    dataZone: n.dataZone ?? null,
    dataS3Endpoint: n.dataS3Endpoint ?? null,
    dataMaxSize: n.dataMaxSize ?? null,
    overlayIpv6: fixtureOverlayIpv6(
      realms.find((r) => r.depth === 0)?.realmId ?? "guardian-root",
      n.anchor
    ),
    hasSavedS3Credentials: n.hasSavedS3Credentials ?? false,
    dataS3AccessKeyId: n.dataS3AccessKeyId ?? null,
    fallback: n.fallback,
    notAfter: n.notAfter,
    exports: n.exports,
    flows: n.flows,
    status: n.status,
    issuedBy: n.issuedBy,
    issuedAt: n.issuedAt,
    revokedBy: n.revokedBy,
    revokedAt: n.revokedAt,
    lastRenewedAt: n.lastRenewed,
    owner: n.owner,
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
  gateway: n.gateway,
  exit: n.exit,
  observer: n.observer,
  dataNode: n.dataNode ?? false,
  defense: n.defense ?? false,
  dataZone: n.dataZone ?? null,
  dataS3Endpoint: n.dataS3Endpoint ?? null,
  fallback: n.fallback,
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

/** The API's refusal, as every fixture area throws it (`fixture-refusal.ts`). */
const Refusal = FixtureRefusal

const ID = "[^/]+"
const pathOf = (pattern: string) => new RegExp(`^/${pattern.replaceAll(":id", ID)}$`)

/**
 * Effective roles granted by Keycloak's two-branch composite hierarchy:
 *   admin   -> admin, manager, auditor, user
 *   manager -> manager, user
 *   auditor -> auditor
 *   user    -> user
 */
const EFFECTIVE_ROLES: Record<Role, readonly Role[]> = {
  admin: ["admin", "manager", "auditor", "user"],
  manager: ["manager", "user"],
  auditor: ["auditor"],
  user: ["user"],
}

/**
 * The roles accepted by each operator route, matching the API's
 * `@RequirePermission(...)` policy under the two-branch hierarchy. Empty array:
 * external-auditor-only.
 */
const ALLOWED: [method: string, path: RegExp, roles: readonly Role[]][] = [
  ["GET", pathOf("guardian"), ["user", "auditor"]],
  ["POST", pathOf("guardian/renew"), ["admin"]],
  ["GET", pathOf("defence/overview"), ["auditor", "manager"]],
  ["GET", pathOf("defence/protections"), ["auditor", "manager"]],
  ["GET", pathOf("defence/catches"), ["auditor", "manager"]],
  ["GET", pathOf("guardian/checklist"), ["admin"]],
  ["POST", pathOf("guardian/checklist/bootstrap-admin/replace"), ["admin"]],
  ["POST", pathOf("guardian/checklist/:id/attest"), ["admin"]],
  ["DELETE", pathOf("guardian/checklist/:id"), ["admin"]],
  ["GET", pathOf("auth/admin-check"), ["admin"]],
  ["GET", pathOf("conflux(/:id)?"), ["user", "auditor"]],
  ["POST", pathOf("conflux/check"), ["admin"]],

  ["GET", pathOf("realms(/:id)?"), ["user", "auditor"]],
  ["POST", pathOf("realms"), ["admin"]],
  ["PATCH", pathOf("realms/:id"), ["admin"]],
  ["DELETE", pathOf("realms/:id"), ["admin"]],
  ["GET", pathOf("realms/:id/nodes(/:id)?"), ["user", "auditor"]],
  ["POST", pathOf("realms/:id/nodes"), ["manager"]],
  ["PATCH", pathOf("realms/:id/nodes/:id"), ["manager"]],
  ["DELETE", pathOf("realms/:id/nodes/:id"), ["manager"]],
  ["DELETE", pathOf("realms/:id/nodes/:id/permanent"), ["manager"]],
  ["GET", pathOf("realms/:id/nodes/:id/manifest"), ["user"]],
  ["GET", pathOf("realms/:id/renewals(/history|/history\\.csv)?"), ["auditor", "manager"]],
  ["GET", pathOf("realms/:id/(telemetry|telemetry/hour|telemetry/series)"), ["user", "auditor"]],
  ["GET", pathOf("realms/:id/nodes/:id/(telemetry|in-band|metrics)"), ["user", "auditor"]],
  ["GET", pathOf("realms/:id/(nodes/:id/)?flows"), ["auditor", "manager"]],
  ["GET", pathOf("realms/:id/blocks"), ["user", "auditor"]],
  ["POST", pathOf("realms/:id/nodes/:id/block"), ["admin"]],
  ["DELETE", pathOf("realms/:id/nodes/:id/block"), ["admin"]],
  ["GET", pathOf("realms/:id/quarantines"), ["user", "auditor"]],
  ["POST", pathOf("realms/:id/nodes/:id/quarantine"), ["admin"]],
  ["DELETE", pathOf("realms/:id/nodes/:id/quarantine"), ["admin"]],
  ["POST", pathOf("realms/:id/nodes/:id/kill-flows"), ["admin"]],
  ["POST", pathOf("realms/:id/nodes/:id/rekey"), ["admin"]],
  ["POST", pathOf("realms/:id/nodes/:id/snapshot"), ["auditor", "manager"]],
  ["GET", pathOf("realms/:id/policies(/:id)?"), ["auditor", "manager"]],
  ["POST", pathOf("realms/:id/policies/rules/simulate"), ["auditor", "manager"]],
  ["POST", pathOf("realms/:id/policies"), ["manager"]],
  ["PUT", pathOf("realms/:id/policies/:id"), ["manager"]],
  ["DELETE", pathOf("realms/:id/policies/:id"), ["manager"]],
  ["POST", pathOf("realms/:id/policies/:id/extend"), ["manager"]],
  ["POST", pathOf("realms/:id/policies/:id/promote-to-block"), ["admin"]],
  ["GET", pathOf("realms/:id/jit-grants"), ["user", "auditor", "manager"]],
  ["POST", pathOf("realms/:id/jit-grants/requests"), ["user", "manager"]],
  ["POST", pathOf("realms/:id/jit-grants/:id/(approve|deny|extend|revoke)"), ["manager"]],
  // Data plane (PR 4).
  ["GET", pathOf("data/cluster"), ["auditor", "manager"]],
  ["GET", pathOf("data/audit(\\.csv)?"), ["user", "auditor", "manager"]],
  ["GET", pathOf("realms/:id/data/(cluster|buckets|acls|acls/:id|freezes)"), ["auditor", "manager"]],
  ["GET", pathOf("realms/:id/data/audit(\\.csv)?"), ["user", "auditor", "manager"]],
  ["POST", pathOf("realms/:id/data/acls/simulate"), ["auditor", "manager"]],
  ["POST", pathOf("realms/:id/data/(buckets|acls|freezes)"), ["manager"]],
  ["PUT", pathOf("realms/:id/data/(buckets|acls)/:id"), ["manager"]],
  ["DELETE", pathOf("realms/:id/data/(buckets|acls|freezes)/:id"), ["manager"]],
  // On-demand VeilNet S3 Explorer & sealed node S3 credentials.
  ["(PUT|DELETE)", pathOf("realms/:id/data/nodes/:id/s3-credentials"), ["manager"]],
  ["(GET|POST|PUT|DELETE)", pathOf("realms/:id/data/s3/.*"), ["manager"]],
  // Optional Enterprise IdP, mappings, realm settings, and SIEM forwarders (PR 5, human admin + auditor only).
  ["GET", pathOf("idp/(status|connectors|links|mappings|siem)"), ["auditor"]],
  ["GET", pathOf("idp/realms/:id/settings"), ["auditor"]],
  ["POST", pathOf("idp/(connectors|links|mappings|siem)"), ["admin"]],
  ["POST", pathOf("idp/connectors/:id/sync"), ["admin"]],
  ["POST", pathOf("idp/mappings/:id/compile"), ["admin"]],
  ["POST", pathOf("idp/siem/:id/export"), ["admin"]],
  ["PUT", pathOf("idp/(connectors|mappings|siem)/:id"), ["admin"]],
  ["PUT", pathOf("idp/realms/:id/settings"), ["admin"]],
  ["DELETE", pathOf("idp/(connectors|links|mappings|siem)/:id"), ["admin"]],
  ["GET", pathOf("realms/:id/(compartments|nodes/:id/taints)"), ["admin"]],
  ["PUT", pathOf("realms/:id/nodes/:id/taints"), ["admin"]],
  ["GET", pathOf("realms/:id/nodes/:id/subnets"), ["manager"]],
  ["PUT", pathOf("realms/:id/nodes/:id/subnets"), ["manager"]],
  ["POST", pathOf("realms/:id/control-credentials"), ["manager"]],
  ["GET", pathOf("realms/:id/control-events(\\.csv)?"), ["auditor", "manager"]],
  ["GET", pathOf("control-events(\\.csv)?"), ["auditor", "manager"]],
  ["GET", pathOf("(realms/:id/)?inventory(/.+)?"), ["auditor", "manager"]],
  // inventory:write: an admin holds it, and an agent's account publishes with it; a person is refused below.
  ["PUT", pathOf("(realms/:id/)?inventory/(plan/agent|report/narrative)"), ["admin"]],

  ["GET", pathOf("accounts/owners"), ["manager"]],
  ["GET", pathOf("accounts"), ["auditor", "manager"]],
  ["GET", pathOf("accounts/(events|events\\.csv)"), ["auditor", "manager"]],
  // accounts:write: a manager's reaches only the users they answer for, and makes one only with their node.
  ["POST", pathOf("accounts(/:id/(unlock|password|sign-out))?"), ["manager"]],
  ["PATCH", pathOf("accounts/:id"), ["manager"]],
  ["DELETE", pathOf("accounts/:id"), ["manager"]],
  ["POST", pathOf("realms/:id/nodes/:id/owner-account"), ["manager"]],

  ["GET", pathOf("service-accounts(/(events|events\\.csv|:id))?"), ["auditor", "manager"]],
  ["POST", pathOf("service-accounts(/:id/rotate)?"), ["manager"]],
  ["PATCH", pathOf("service-accounts/:id"), ["manager"]],
  ["DELETE", pathOf("service-accounts/:id"), ["manager"]],

  ["GET", pathOf("realms/:id/members"), ["auditor"]],
  ["POST", pathOf("realms/:id/members(/provision|/:id/password)?"), ["admin"]],
  ["PATCH", pathOf("realms/:id/members/:id(/account)?"), ["admin"]],
  ["DELETE", pathOf("realms/:id/members/:id(/account)?"), ["admin"]],

  ["GET", pathOf("pki/(events|events\\.csv)"), ["auditor", "manager"]],
  ["GET", pathOf("pki/.+"), ["auditor", "manager"]],
  // A manager makes authorities and works only with what they made, as the API's `PkiController` lets them.
  ["POST", pathOf("pki/(authorities|authorities/:id/crl|certificates/:id/revoke)"), ["manager"]],
  ["PATCH", pathOf("pki/authorities/:id"), ["manager"]],
  ["POST", pathOf("pki/(certificates|requests|certificates/:id/renew|endpoints|endpoints/probe|endpoints/:id/probe)"), ["manager"]],
  ["DELETE", pathOf("pki/endpoints/:id"), ["manager"]],

  ["POST", pathOf("audit/(audits|audits/:id/members|audits/:id/close)"), ["admin"]],
  ["DELETE", pathOf("audit/audits/:id/members/:id"), ["admin"]],
  ["POST", pathOf("audit/audits/:id/requests(/:id/decision)?"), []],
  ["POST", pathOf("audit/audits/:id/requests/:id/(comments|answer)"), ["admin"]],
  ["POST", pathOf("audit/(reviews|reviews/:id/close|signing-keys/rotate)"), ["admin"]],
  ["PATCH", pathOf("audit/(reviews/:id/items/:id|tests/:id)"), ["admin"]],
  ["POST", pathOf("audit/tests/run"), ["admin"]],
  // Every manager reads the Audit product whole; only an admin changes it.
  ["GET", pathOf("audit/.+"), ["auditor", "manager"]],

  // A user reads the findings about their own nodes, and the records those nodes made, as their agent reports them.
  ["GET", pathOf("findings(/summary)?"), ["user", "auditor"]],
  ["GET", pathOf("realms/:id/findings/:id"), ["user", "auditor"]],
  // findings:write: a manager and a user hold it (a user's agent reports on their nodes), but reporting and updating
  // are an agent's, and every write is an operator's: a person is refused below, a user as no manager.
  ["POST", pathOf("realms/:id/findings(/:id/updates)?"), ["user"]],
  ["POST", pathOf("realms/:id/findings/:id/(status|actions/:id/done)"), ["user"]],
  ["GET", pathOf("realms/:id/flow-records/(coverage|:id)"), ["user", "auditor"]],
  ["POST", pathOf("realms/:id/flow-records/(search|summarize|compare)"), ["user", "auditor"]],

  // A user has an agent of their own, which hunts on their nodes; an auditor reads every agent's runs.
  ["GET", pathOf("agent/(account|account/links|tasks|runs|runs/last)"), ["user", "auditor"]],
  ["GET", pathOf("agents"), ["auditor", "manager"]],
  // findings:write or inventory:write: checking in is the agent's; a person is refused below.
  ["POST", pathOf("agent/check-ins"), ["user"]],
  ["POST", pathOf("agent/(tasks/:id/(on|off)|account/rotate)"), ["user"]],
  ["PUT", pathOf("agent/(tasks/:id|account/block|account/redirects)"), ["user"]],
  ["PATCH", pathOf("agent/account"), ["user"]],
  ["DELETE", pathOf("agent/(account|account/links/:id)"), ["user"]],
  ["POST", pathOf("agent/oauth/(preview|approve)"), ["user"]],
]

const allowedRoles = (method: string, path: string) => ALLOWED.find(([m, p]) => m === method && p.test(path))?.[2]

/** An answer with a status of its own and a body that is not an error's. */
class Answer {
  constructor(
    readonly status: number,
    readonly body: unknown
  ) {}
}

/** A file to save rather than JSON: an export, or a conflux build. */
class Download {
  constructor(readonly file: Attachment) {}
}

const HOUR = 3_600_000

/** A renewal as the API answers it, its id stable for as long as the fixture lives. */
function renewalOut(r: { at: string; nodeId: string; outcome: string; reason: string; source: string; anchor: string }) {
  return {
    id: `${r.nodeId}:${r.at}`,
    nodeId: r.nodeId,
    at: r.at,
    outcome: r.outcome,
    reason: r.reason || null,
    sourceAddr: r.source,
    presentedAnchorId: r.anchor,
  }
}

/** What the agent's plan names its steps over: the plan Discover shows, as the API checks the keys against it. */
const PLAN_QUERY = { window: "7d", source: "all", policy: "nist" } as const
/**
 * What the fixtures count an agent's changes since over, for its plan and its
 * report sections alike: every network's traffic, as the API's
 * `InventoryService.changedSince` counts it, over a month that holds the
 * fixture analyses' week.
 */
const CHANGES_QUERY = { window: "30d", source: "all", policy: "nist" } as const
/** The API's refusal of a person who publishes an agent's analysis. */
const AGENT_PUBLISHES = "An AI agent's account publishes its analysis; the computed plan and report are everyone's."

function s3EndpointError(raw: string): string | null {
  if (raw.length > 128 || /[\x00-\x1f\x7f\s/@?#]/.test(raw)) {
    return "S3 endpoint hint must be overlay:<port> or <ip>:<port> without credentials, schemes, or paths."
  }
  if (raw.toLowerCase().startsWith("overlay:")) {
    const portStr = raw.slice("overlay:".length)
    if (!/^[1-9]\d{0,4}$/.test(portStr) || Number(portStr) > 65_535) {
      return "S3 overlay port must be an integer from 1 to 65535."
    }
    return null
  }
  let host: string
  let portStr: string
  let bracketed = false
  if (raw.startsWith("[")) {
    bracketed = true
    const close = raw.indexOf("]")
    if (close === -1 || raw[close + 1] !== ":") {
      return "S3 endpoint hint must be overlay:<port> or <ip>:<port>."
    }
    host = raw.slice(1, close)
    portStr = raw.slice(close + 2)
  } else {
    const colon = raw.lastIndexOf(":")
    if (colon === -1 || raw.indexOf(":") !== colon) {
      return "S3 endpoint hint must be overlay:<port> or <ip>:<port>."
    }
    host = raw.slice(0, colon)
    portStr = raw.slice(colon + 1)
  }
  if (!/^[1-9]\d{0,4}$/.test(portStr) || Number(portStr) > 65_535) {
    return "S3 endpoint port must be an integer from 1 to 65535."
  }
  if (!bracketed) {
    if (!isIPv4(host)) return "S3 endpoint hint must be overlay:<port> or <ip>:<port>."
    const first = Number(host.split(".")[0])
    if (host === "0.0.0.0" || (first >= 224 && first <= 239)) {
      return "S3 endpoint hint must be a unicast non-wildcard address."
    }
    return null
  }
  const g = parseIpv6Groups(host)
  if (!g) return "S3 endpoint hint must be overlay:<port> or <ip>:<port>."
  if (g.every((x) => x === 0) || (g[0] & 0xff00) === 0xff00) {
    return "S3 endpoint hint must be a unicast non-wildcard address."
  }
  const isV4Mapped = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff
  if (isV4Mapped) {
    const first = (g[6] >> 8) & 0xff
    if ((g[6] === 0 && g[7] === 0) || (first >= 224 && first <= 239)) {
      return "S3 endpoint hint must not use an unspecified or multicast address."
    }
  }
  return null
}

/** A record without one of its fields. */
function omit<T extends object, K extends keyof T>(record: T, key: K): Omit<T, K> {
  const out: Partial<T> = { ...record }
  delete out[key]
  return out as Omit<T, K>
}

/** A fixture record as the API answers it: the realm it is filed under is the route's, not a field. */
const withoutRealm = <T extends { realm: string }>(record: T) => omit(record, "realm")

/**
 * An answer: JSON, or with `headers` a file's text, which the BFF passes on as
 * the API's own download would arrive (`Content-Type`, `Content-Disposition`).
 */
export type FixtureBackend = (
  method: string,
  path: string,
  query: URLSearchParams,
  body: unknown,
  /** Who asks, as the fixture console was signed in: the audit area answers by it. */
  caller?: FixtureCaller
) => { status: number; body: unknown; headers?: Record<string, string> }

/** `length` lower-case hex characters, stable for a seed: what the API prints a key or a taint as. */
const hex = (seed: string, length: number) =>
  Array.from(h32(seed, length / 2), (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("")

/**
 * A Subnets order as a fixture machine carries it out, by anchor's rules: an
 * entry resolves against the private networks the host is on — a network by
 * its exact prefix, an interface by name, `*` for every one — and one that does
 * not is the whole list refused, in anchor's words. A gateway's site LAN is on
 * `eth1`; no other fixture machine is on a network it could serve.
 */
function serve(name: string, entries: string[], lan: string | null, taints: string[]) {
  const refused = (why: string) => new Refusal(409, `setting subnets: ${name} refused the order: ${why}`)
  const offered: string[] = []
  for (const entry of entries) {
    const [spec, bound] = entry.split("@")
    if (spec === "*") {
      if (!lan) throw refused("hostnet: not attached to that network: this host is on no private network")
      offered.push(lan)
    } else if (spec.includes("/")) {
      if (spec !== lan) throw refused(`hostnet: not attached to that network: ${spec}`)
      offered.push(spec)
    } else if (spec === "eth1" && lan) offered.push(lan)
    else throw refused(`hostnet: not attached to that network: ${spec} has no private network`)
    const outside = bound?.split("+").find((t) => !taints.includes(t))
    if (outside !== undefined) throw refused(`anchor: entry "${entry}" is bound to ${outside}, and the anchor is not in it`)
  }
  return { offered: [...new Set(offered)], withheld: [] }
}

/** How a fixture backend starts. */
interface FixtureStart {
  /**
   * A new account's first sign-in (`guardian_fixture_fresh`): no AI agent of
   * its own yet, and "Connect your AI" not answered. Without it the fixture's
   * person answered long ago, as every other spec expects.
   */
  fresh?: boolean
}

function createFixtureBackend({ fresh = false }: FixtureStart = {}): FixtureBackend {
  // A credential whose chain grants no level (DEPLOYMENT.pathLen 0) never had a
  // sub-realm, so the fixture fleet is its guardian realm alone, as a real one
  // is. A downgrade -- sub-realms still there over pathLen 0 -- is the e2e
  // suite's guardianAs({ pathLen: 0 }) over this fleet.
  const initialRealms = REALMS.filter((r) => DEPLOYMENT.pathLen > 0 || r.depth === 0)
  let realms = initialRealms.map(toApiRealm)
  let nodes = NODES.filter((n) => realms.some((r) => r.id === n.realm)).map((n) => toApiNode(n, realms))
  const renewals = seedRenewals(NODES)
  const stamp = () => new Date(getNow()).toISOString()
  const accounts: ApiAccount[] = ACCOUNTS.map((a) => ({ ...a, pending: [...a.pending] }))
  const accountEvents: ApiAccountEvent[] = ACCOUNT_EVENTS.map((e) => ({ ...e }))
  let serviceAccounts: ApiServiceAccount[] = SERVICE_ACCOUNTS.filter((s) => !fresh || s.id !== FIXTURE_AGENT_ID).map((s) => ({
    ...s,
    scopes: [...s.scopes],
    realmIds: [...s.realmIds],
  }))
  let realmMembers: ApiRealmMember[] = REALM_MEMBERS.map((m) => ({ ...m }))
  const checklistRecords = new Map<StackChecklistKey, ApiStackChecklistRecord>()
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
  // Start with no active soft quarantines so existing baselines stay unchanged.
  let quarantines: (ApiQuarantine & { realm: string })[] = []
  const controlEvents: (ApiControlEvent & { realm: string })[] = CONTROL_EVENTS.map((e) => ({ ...e, details: { ...e.details } }))
  // Where each node was commissioned — sealed in the API, so never on the node
  // — and where an admin has moved it since.
  const commissioned: Record<string, string[]> = Object.fromEntries(NODES.map((n) => [n.id, n.taints ?? []]))
  const moves: Record<string, NonNullable<ApiCompartments["moved"]>> = {}
  // What each node serves, as the machine would say. gateway-1 was started
  // with `conflux up --subnet 192.168.20.0/24`, its site LAN on eth1.
  const lans: Record<string, string> = { "n-gateway-1": "192.168.20.0/24" }
  const served: Record<string, Omit<ApiSubnets, "nodeId">> = {
    "n-gateway-1": { entries: ["192.168.20.0/24"], source: "machine", by: null, at: null, withheld: [], offered: ["192.168.20.0/24"] },
  }
  const compartmentsOf = (nodeId: string): ApiCompartments => ({
    nodeId,
    commissioned: commissioned[nodeId] ?? [],
    moved: moves[nodeId] ?? null,
  })
  const servedBy = (nodeId: string): ApiSubnets => ({
    nodeId,
    ...(served[nodeId] ?? { entries: [], source: "machine", by: null, at: null, withheld: [], offered: [] }),
  })
  const me = accounts.find((a) => a.self)!
  // The release this guardian serves, and where its updater stands: a check moves `checkedAt`.
  let conflux = structuredClone(CONFLUX)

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

  // The service accounts' events: the links of a person's agent, as the approval page and Unlink write them.
  let serviceAccountEvents: ApiServiceAccountEvent[] = []

  // The certificate service: its authorities, what they issued, the endpoints probed.
  const pki = createFixturePki()

  // Replicated policies, active defense, rule simulation, and offline JIT grants (PR 3).
  let resolveProvenance: IdpProvenanceResolver = () => []
  const callResolveProvenance: IdpProvenanceResolver = (...args) => resolveProvenance(...args)
  let policyEventSeq = 0
  const policiesApi = createFixturePolicies({
    refusal: (status, message) => new Refusal(status, message),
    nodes: () => nodes,
    resolveProvenance: callResolveProvenance,
    recordEvent: (realmId, nodeId, action, details) => {
      controlEvents.unshift({
        id: `ce-p3-${++policyEventSeq}`,
        at: new Date(FIXTURE_NOW).toISOString(),
        actor: me.username,
        realm: realmId,
        nodeId,
        action,
        outcome: "done",
        details,
        message: null,
        sourceAddr: "127.0.0.1",
      })
    },
    blockNode: (realmId, nodeId, reason) => {
      const node = nodeOf(nodeId)
      const since = new Date(FIXTURE_NOW).toISOString()
      blocks = [
        ...blocks.filter((x) => x.anchorId !== node.anchorId),
        {
          realm: realmId,
          anchorId: node.anchorId,
          nodeId: node.id,
          nodeName: node.name,
          issuer: adminNodeOf(realmId),
          since,
          until: null,
          reason,
        },
      ]
      controlEvents.unshift({
        id: `ce-p3-${++policyEventSeq}`,
        at: since,
        actor: me.username,
        realm: realmId,
        nodeId: node.id,
        action: "blocked",
        outcome: "done",
        details: { reason, reached: 6 },
        message: null,
        sourceAddr: "127.0.0.1",
      })
      return { nodeId: node.id, anchorId: node.anchorId, reason, until: null, reached: 6 }
    },
  })

  // Data plane cluster, buckets, ACLs, freezes, simulator, and audit (PR 4).
  const dataApi = createFixtureData({
    refusal: (status, message) => new Refusal(status, message),
    nodes: () => nodes,
    realmAnchorId: (realmId) => realms.find((r) => r.id === realmId)?.realmId ?? `realm${"0".repeat(52)}`,
    realmAnchorIds: () => realms.map((r) => r.realmId),
    compartmentsOf,
    resolveProvenance: callResolveProvenance,
    recordEvent: (realmId, nodeId, action, details) => {
      controlEvents.unshift({
        id: `ce-p4-${++policyEventSeq}`,
        at: new Date(FIXTURE_NOW).toISOString(),
        actor: me.username,
        realm: realmId,
        nodeId,
        action,
        outcome: "done",
        details,
        message: null,
        sourceAddr: "127.0.0.1",
      })
    },
  })

  const DATA_AUDIT_CSV_HEADER = [
    "observedAt",
    "id",
    "realmId",
    "nodeId",
    "op",
    "outcome",
    "callerAnchorId",
    "callerRealmPath",
    "bucket",
    "objectId",
    "manifestVersion",
    "shardIndex",
    "bytes",
    "latencyMs",
    "ruleId",
    "grantId",
    "pqcSuite",
  ]
  const dataAuditCsvDownload = (realmIds: string[] | null, query: URLSearchParams, ownedIds: Set<string> | null) => {
    const csvQuery = new URLSearchParams(query)
    csvQuery.delete("limit")
    csvQuery.delete("cursor")
    csvQuery.set("limit", "200")
    const allItems: ReturnType<typeof dataApi.queryAudit>["items"] = []
    for (;;) {
      const page = dataApi.queryAudit(realmIds, csvQuery, ownedIds)
      allItems.push(...page.items)
      if (!page.nextCursor) break
      csvQuery.set("cursor", page.nextCursor)
    }
    return new Download({
      type: "text/csv; charset=utf-8",
      filename: fixtureCsvName("data-audit", query),
      text: fixtureCsv(
        DATA_AUDIT_CSV_HEADER,
        allItems.map((o) => ({ ...o, at: o.observedAt })),
        query,
        (o) => [
          o.observedAt,
          o.id,
          o.realmId,
          o.nodeId ?? "",
          o.op,
          o.outcome,
          o.callerAnchorId ?? "",
          o.callerRealmPath ?? "",
          o.bucket ?? "",
          o.objectId ?? "",
          o.manifestVersion ?? "",
          o.shardIndex ?? "",
          o.bytes,
          o.latencyMs ?? "",
          o.ruleId ?? "",
          o.grantId ?? "",
          o.pqcSuite ?? "",
        ],
        { toInclusive: true }
      ),
    })
  }

  const s3Api = createFixtureS3({
    nodes: () => nodes,
    updateNode: (nodeId, patch) => {
      nodes = nodes.map((n) => (n.id === nodeId ? { ...n, ...patch } : n))
    },
    buckets: (realmId) => dataApi.bucketViews(realmId),
    refusal: (status, message) => new Refusal(status, message),
  })

  // Optional Enterprise IdP, mappings, realm settings, and SIEM forwarders (PR 5).
  const idpApi = createFixtureIdp({
    refusal: (status, message) => new Refusal(status, message),
    nodes: () => nodes,
    realms: () => realms.map((r) => ({ id: r.id, name: r.name })),
    onCompileMapping: (mapping, matchedAnchorIds) => {
      if (mapping.targetKind === "data-acl") dataApi.applyIdpCompiledAcl(mapping, matchedAnchorIds)
      else policiesApi.applyIdpCompiledRules(mapping, matchedAnchorIds)
    },
    onDeleteMapping: (mapping) => {
      if (mapping.targetKind === "data-acl") dataApi.removeIdpMappingAcl(mapping)
      else policiesApi.removeIdpMappingRules(mapping)
    },
    recordEvent: (realmId, nodeId, action, details) => {
      controlEvents.unshift({
        id: `ce-p5-${++policyEventSeq}`,
        at: new Date(FIXTURE_NOW).toISOString(),
        actor: me.username,
        realm: realmId,
        nodeId,
        action,
        outcome: "done",
        details,
        message: null,
        sourceAddr: "127.0.0.1",
      })
    },
  })
  resolveProvenance = idpApi.provenanceFor

  /** Every active realm's inventory, for what changed since the agent wrote. */
  const activeInventories = () => realms.filter((r) => r.status === "active").map((r) => fixtureInventory(nodes, r.id, CHANGES_QUERY))
  /** The agent's newest sections for one realm's report, or every active realm's. */
  const narrativeOf = (realmId: string | null) =>
    fixtureNarrative(realmId, () => (realmId ? [fixtureInventory(nodes, realmId, CHANGES_QUERY)] : activeInventories()))

  /** A readiness report, one realm's or every active realm's: each read a new one, as each read of the API's is a record. */
  const report = (realmId: string | null, query: URLSearchParams, caller: FixtureCaller) => {
    if (query.has("narrative") && query.get("narrative") !== "none")
      throw new Refusal(400, "narrative must be one of the following values: none")
    const active = realms.filter((r) => r.status === "active")
    const inScope = realmId ? [realmOf(realmId)] : active
    // A manager's lists the TLS endpoints and certificates they made, whatever their realms.
    const manager = caller.role === "scoped-manager" || fixtureRole(caller.role) === "manager"
    const by = caller.role === "scoped-manager" ? SCOPED_MANAGER_SESSION.username : me.username
    const list = (what: "endpoints" | "certificates") =>
      pki("GET", ["pki", what], new URLSearchParams(), undefined, { name: by, mine: manager, writesAll: !manager })
    return fixtureReport({
      nodes,
      realms: inScope.map((r) => ({ id: r.id, name: r.name, cidr: r.cidr })),
      others: caller.role === "scoped-manager" ? [] : realmId ? active.filter((r) => r.id !== realmId).map((r) => r.name) : [],
      all: !realmId,
      q: inventoryQuery(query),
      endpoints: list("endpoints") as ApiEndpoint[],
      certificates: list("certificates") as ApiCertificate[],
      madeByOnly: manager,
      deployment: DEPLOYMENT.name,
      // The report names its realm, so the narrative it carries does not; `narrative=none` asks for the computed report alone.
      narrative: query.get("narrative") === "none" ? null : ((n) => n && omit(n, "realmId"))(narrativeOf(realmId)),
      preparedBy:
        caller.role === "scoped-manager"
          ? { username: SCOPED_MANAGER_SESSION.username, role: "guardian-manager" }
          : { username: me.username, role: ROLE_LADDER.find((r) => r.role === fixtureRole(caller.role))?.id ?? null },
    })
  }
  // Keycloak's own records, as guardian keeps them.
  const audit = createFixtureAudit(() => accounts)

  /** A new service account, as the API's `ServiceAccountsService.create` makes one: its secret shown once. */
  const createServiceAccount = (input: CreateServiceAccountBody, by: string) => {
    const cleanName = typeof input.name === "string" ? input.name.trim().toLowerCase() : ""
    if (!SLUG_ID.test(cleanName)) {
      throw new Refusal(400, 'name must be 2 to 63 lowercase letters, digits, ".", "_" or "-", starting with a letter or digit')
    }
    if (serviceAccounts.some((s) => !s.revoked && s.name === cleanName)) {
      throw new Refusal(409, `An active service account named "${cleanName}" already exists.`)
    }
    const now = stamp()
    // Unique however quickly two are made: a revoked account keeps its id.
    let n = Date.now()
    const idOf = (k: number) => `5f1c0a2e-0000-4000-8000-${String(k).slice(-12).padStart(12, "0")}`
    while (serviceAccounts.some((s) => s.id === idOf(n))) n += 1
    const saId = idOf(n)
    const sa: ApiServiceAccount = {
      id: saId,
      name: cleanName,
      description: input.description?.trim() ?? "",
      clientId: `guardian-sa-${hex(cleanName + now + saId, 12)}`,
      subject: `5f1c0a2e-0000-4000-8000-${hex(saId, 12)}`,
      scopes: [...input.scopes],
      realmScope: input.realmScope,
      realmIds: input.realmScope === "specific" ? [...(input.realmIds ?? [])] : [],
      enabled: true,
      expired: false,
      revoked: false,
      expiresAt: new Date(getNow() + input.expiresInDays * DAY).toISOString(),
      createdBy: by,
      createdAt: now,
      updatedAt: now,
      lastUsedAt: null,
      revokedBy: null,
      revokedAt: null,
    }
    serviceAccounts = [sa, ...serviceAccounts]
    return { serviceAccount: sa, clientSecret: `gsec_${hex(saId, 32)}` }
  }
  /** A change to an account, an admin's on Service accounts or an agent's owner's: given, or worked out from it as it is. */
  const updateServiceAccount = (
    id: string,
    change:
      | Partial<Pick<ApiServiceAccount, "scopes" | "enabled" | "realmScope" | "realmIds" | "description" | "expiresAt" | "expired">>
      | ((current: ApiServiceAccount) => Partial<ApiServiceAccount>)
  ) => {
    const existing = serviceAccounts.find((s) => s.id === id)
    if (!existing) throw new Refusal(404, "Service account not found")
    if (existing.revoked) throw new Refusal(409, "This service account has been revoked and cannot be modified.")
    const updated: ApiServiceAccount = {
      ...existing,
      ...(typeof change === "function" ? change(existing) : change),
      updatedAt: stamp(),
    }
    serviceAccounts = serviceAccounts.map((s) => (s.id === id ? updated : s))
    return updated
  }
  /** A new secret; the old one stops working. */
  const rotateServiceAccount = (id: string) => {
    const existing = serviceAccounts.find((s) => s.id === id)
    if (!existing) throw new Refusal(404, "Service account not found")
    if (existing.revoked) throw new Refusal(409, "Cannot rotate secret for a revoked service account.")
    return { id: existing.id, clientId: existing.clientId, clientSecret: `gsec_${hex(id + stamp(), 32)}` }
  }
  /** The active sub-realms a person operates, as the API's `followOwner` and `agentOf` read them. */
  const operatedBy = (subject: string) =>
    realmMembers
      .filter(
        (m) =>
          m.subject === subject &&
          m.access === "operator" &&
          realms.some((r) => r.id === m.realmId && r.status === "active" && r.depth > 0)
      )
      .map((m) => m.realmId)
  // Each person's agent: its account, tasks, runs, linked clients and the approval page that links one.
  const agents = createFixtureAgents({
    accounts: () => serviceAccounts,
    create: createServiceAccount,
    update: updateServiceAccount,
    rotate: rotateServiceAccount,
    record: (account, action, by, what) => {
      serviceAccountEvents = [
        {
          id: `sae-${serviceAccountEvents.length + 1}`,
          at: stamp(),
          actor: by,
          serviceAccountId: account.id,
          clientId: account.clientId,
          name: account.name,
          action,
          outcome: what.refused ? "failed" : "done",
          detail: what.detail,
          error: what.refused ?? null,
          sourceAddr: "10.4.0.12",
        },
        ...serviceAccountEvents,
      ]
    },
    realms: () => realms.filter((r) => r.status === "active").map((r) => ({ id: r.id, createdAt: r.createdAt })),
    operatedBy,
    me: { username: me.username, subject: me.id },
    now: getNow(),
    fresh,
  })
  /**
   * "Connect your AI", answered: by the person each role stands for, as the API keeps it per account
   * (`OnboardingService`). Unanswered, it is due for a new account with no agent, as the API's is.
   */
  const onboarding = new Map<string, "connected" | "skipped">()
  /** Whom the fixture's role stands for, as the agents key them: a user's agent is kept apart. */
  const personOf = (role: string | undefined) =>
    role === "scoped-manager"
      ? { person: SCOPED_MANAGER_SESSION.username, user: false }
      : { person: me.username, user: fixtureRole(role) === "user" }
  /** `GET /auth/me`'s `onboarding`: none for a role with no agent of its own (an auditor's), as the API's. */
  const onboardingOf = (role: string | undefined) => {
    const tier = role === "scoped-manager" ? "manager" : fixtureRole(role)
    if (role === "external-auditor" || !tier || tier === "auditor") return "none"
    const { person, user } = personOf(role)
    return onboarding.get(`${person}${user ? " (user)" : ""}`) ?? (!fresh || agents.made(person, user) ? "connected" : "due")
  }
  /** `PUT /auth/me/onboarding`, as the API's DTO and `OnboardingService.record` take it. */
  const answerOnboarding = (role: string | undefined, body: unknown) => {
    const outcome = (body as { outcome?: unknown } | undefined)?.outcome
    if (outcome !== "connected" && outcome !== "skipped") throw new Refusal(400, "outcome must be one of the following values: connected, skipped")
    if (onboardingOf(role) === "none")
      throw new Refusal(403, "Only an admin, a manager, or a user who is no auditor connects an AI agent of their own.")
    const { person, user } = personOf(role)
    onboarding.set(`${person}${user ? " (user)" : ""}`, outcome)
    return { onboarding: outcome }
  }
  const unique = (xs: unknown[]) => new Set(xs).size === xs.length
  const saFieldChecks = {
    description: (v: unknown) => {
      if (typeof v !== "string") throw new Refusal(400, "description must be a string")
      if (v.trim().length > 240) throw new Refusal(400, "description must be shorter than or equal to 240 characters")
    },
    scopes: (v: unknown) => {
      if (!Array.isArray(v)) throw new Refusal(400, "scopes must be an array")
      if (v.length === 0) throw new Refusal(400, "scopes should not be empty")
      if (!unique(v)) throw new Refusal(400, "All scopes's elements must be unique")
      if (v.some((x) => !(SERVICE_ACCOUNT_SCOPES as readonly unknown[]).includes(x)))
        throw new Refusal(400, `each value in scopes must be one of the following values: ${SERVICE_ACCOUNT_SCOPES.join(", ")}`)
    },
    realmScope: (v: unknown, allowed: readonly string[]) => {
      if (!allowed.includes(v as string)) throw new Refusal(400, `realmScope must be one of the following values: ${allowed.join(", ")}`)
    },
    realmIds: (v: unknown) => {
      if (!Array.isArray(v)) throw new Refusal(400, "realmIds must be an array")
      if (!unique(v)) throw new Refusal(400, "All realmIds's elements must be unique")
      // Fixture sub-realms use slug IDs (e.g. "lab", "office") rather than API UUIDv4s, so string type replaces @IsUUID('4').
      if (v.some((x) => typeof x !== "string")) throw new Refusal(400, "each value in realmIds must be a string")
    },
    expiresInDays: (v: unknown) => {
      intBounds(v, "expiresInDays", 1, 365)
    },
  }
  const validateServiceAccountRealmScope = (scope: string, realmIds: readonly string[], scopes: readonly string[]) => {
    if (scope === "specific" && realmIds.length === 0) {
      throw new Refusal(400, 'realmIds must name at least one sub-realm when realmScope is "specific".')
    }
    if (scope !== "specific" && realmIds.length > 0) {
      throw new Refusal(400, 'realmIds may only be provided when realmScope is "specific".')
    }
    if (scope !== "all" && (scopes.includes("compliance:read") || scopes.includes("compliance:write"))) {
      throw new Refusal(400, 'compliance:read and compliance:write require realmScope "all".')
    }
  }
  /** A new service account's body as the API's pipe takes it (`CreateServiceAccountDto`): refused before any role-bound lookup. */
  const CREATE_SA_FIELDS = ["name", "description", "scopes", "realmScope", "realmIds", "expiresInDays"] as const
  const serviceAccountCreate = (body: unknown): CreateServiceAccountBody => {
    const raw = onlyKnown(body, CREATE_SA_FIELDS)
    const cleanName = typeof raw.name === "string" ? raw.name.trim().toLowerCase() : ""
    if (!SLUG_ID.test(cleanName)) {
      throw new Refusal(400, 'name must be 2 to 63 lowercase letters, digits, ".", "_" or "-", starting with a letter or digit')
    }
    if (raw.description !== undefined) saFieldChecks.description(raw.description)
    saFieldChecks.scopes(raw.scopes)
    saFieldChecks.realmScope(raw.realmScope, ["all", "specific", "own-created"])
    if (raw.realmIds !== undefined) saFieldChecks.realmIds(raw.realmIds)
    saFieldChecks.expiresInDays(raw.expiresInDays)
    return raw as unknown as CreateServiceAccountBody
  }
  /** A service account's change as the API's pipe takes it (`UpdateServiceAccountDto`): refused before any lookup. */
  const UPDATE_SA_FIELDS = ["description", "scopes", "realmScope", "realmIds", "enabled", "expiresInDays"] as const
  const serviceAccountChange = (body: unknown): UpdateServiceAccountBody => {
    // `UpdateServiceAccountDto`, through the API's pipe: no field it does not name, and each as it says.
    const raw = onlyKnown(body, UPDATE_SA_FIELDS)
    const has = (k: string) => raw[k] !== undefined
    if (has("description")) saFieldChecks.description(raw.description)
    if (has("scopes")) saFieldChecks.scopes(raw.scopes)
    if (has("realmScope")) saFieldChecks.realmScope(raw.realmScope, ["all", "specific", "own-created", "owned-nodes"])
    if (has("realmIds")) saFieldChecks.realmIds(raw.realmIds)
    if (has("enabled") && typeof raw.enabled !== "boolean") throw new Refusal(400, "enabled must be a boolean value")
    if (has("expiresInDays")) saFieldChecks.expiresInDays(raw.expiresInDays)
    expectObject(body)
    return raw as UpdateServiceAccountBody
  }
  /**
   * A service account changed by an admin on Service accounts, or a person's
   * agent's by its owner on their Agent page (the API's `update`, `from`):
   * either never gives an agent more than its owner may hold, and what either
   * took off stays off. An end its owner sets is theirs as guardian's is.
   */
  const changeServiceAccount = (id: string, input: UpdateServiceAccountBody, from: "admin" | "owner") => {
    const updated = updateServiceAccount(id, (existing) => {
      const nextRealmScope = input.realmScope !== undefined ? input.realmScope : existing.realmScope
      const nextRealmIds =
        input.realmIds !== undefined
          ? [...input.realmIds]
          : nextRealmScope === "specific"
            ? [...existing.realmIds]
            : []
      const refused = agents.adminChange(existing, input, nextRealmScope, nextRealmIds)
      if (refused) throw new Refusal(409, refused)
      return {
        description: input.description !== undefined ? input.description.trim() : existing.description,
        scopes: input.scopes !== undefined ? [...input.scopes] : existing.scopes,
        realmScope: nextRealmScope,
        realmIds: nextRealmIds,
        enabled: input.enabled !== undefined ? input.enabled : existing.enabled,
        expiresAt:
          input.expiresInDays !== undefined
            ? new Date(getNow() + input.expiresInDays * DAY).toISOString()
            : existing.expiresAt,
        expired: input.expiresInDays !== undefined ? false : existing.expired,
      }
    })
    // An enable or disable is the person's who made it: an agent's account is no longer one its tasks paused.
    if (input.enabled !== undefined) agents.adminSet(id)
    if (from === "owner" && input.expiresInDays !== undefined) agents.ownerEnd(id, updated.expiresAt)
    return updated
  }
  /** Revoked by an admin, or by its owner: every token it holds is refused from now. */
  const revokeServiceAccount = (existing: ApiServiceAccount) => {
    if (existing.revoked) throw new Refusal(409, "Service account is already revoked.")
    const now = stamp()
    serviceAccounts = serviceAccounts.map((s) =>
      s.id === existing.id
        ? { ...s, enabled: false, revoked: true, revokedAt: now, revokedBy: me.username, updatedAt: now }
        : s
    )
  }
  // The agents' findings, shared per realm.
  const findingsOf = createFixtureFindings(
    () => nodes,
    (n) => toApiTelemetry(n).reporting === false,
    (realmId) => realms.some((r) => r.id === realmId && r.status === "active")
  )

  function route(method: string, path: string, query: URLSearchParams, body: unknown, caller: FixtureCaller = {}): unknown {
    const [a, id, b, nodeId, c] = path.split("/").filter(Boolean)
    // A manager of some realms: their memberships of active sub-realms, as the API's `readableRealmIds` reads them.
    const myMemberships =
      caller.role === "scoped-manager"
        ? realmMembers.filter(
            (m) =>
              m.subject === SCOPED_MANAGER_SESSION.subject &&
              realms.some((r) => r.id === m.realmId && r.status === "active" && r.depth > 0)
          )
        : null

    // An outside auditor reaches who it is and the audits it is in, and nothing else.
    if (caller.role === "external-auditor") {
      if (method === "GET" && a === "auth" && id === "me")
        return {
          subject: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0007",
          username: "e.marsh",
          roles: ["guardian-external-auditor"],
          kind: "human",
          realmScope: "none",
          onboarding: "none",
        }
      if (a !== "audit") throw new Refusal(403, "Forbidden resource")
    } else if (myMemberships) {
      if (method === "GET" && a === "auth" && id === "me") {
        return {
          subject: SCOPED_MANAGER_SESSION.subject,
          username: SCOPED_MANAGER_SESSION.username,
          roles: ["guardian-manager", "guardian-user"],
          kind: "human",
          realmScope: "specific",
          memberships: myMemberships.map((m) => ({
            realmId: m.realmId,
            realmName: realms.find((r) => r.id === m.realmId)?.name ?? m.realmId,
            access: m.access,
          })),
          onboarding: onboardingOf(caller.role),
        }
      }
      if (method === "PUT" && path === "/auth/me/onboarding") return answerOnboarding(caller.role, body)
      const allowedGlobal =
        (a === "health" && id === "ready") ||
        (a === "guardian" && !id && method === "GET") ||
        (a === "conflux" && method === "GET") ||
        (a === "accounts" && id === "owners" && !b && method === "GET") ||
        // A manager of some realms has an agent of their own (`findings:write`), and reads their realms' findings.
        a === "agent" ||
        (a === "findings" && method === "GET") ||
        // Manage for the realms they operate: the users and service accounts they answer for, the certificates they
        // made, and Activity in their scope; the Audit product to read, as the API's `assertStackReader` lets them.
        a === "accounts" ||
        a === "service-accounts" ||
        a === "pki" ||
        (a === "agents" && method === "GET") ||
        (a === "audit" && method === "GET") ||
        ((a === "control-events" || a === "control-events.csv") && method === "GET") ||
        (a === "data" && (id === "cluster" || id === "audit" || id === "audit.csv") && method === "GET") ||
        (a === "defence" && (id === "overview" || id === "protections" || id === "catches") && method === "GET")
      if (!allowedGlobal) {
        if (a !== "realms") throw new Refusal(403, "Forbidden resource")
        if (!id) {
          if (method !== "GET") throw new Refusal(403, "Forbidden resource")
        } else {
          // The API's pipes refuse a findings or flow-records request before its controller checks access.
          if (b === "findings" || b === "flow-records") findingsOf.check(method, path.split("/").filter(Boolean), body)
          const membership = myMemberships.find((m) => m.realmId === id)
          if (!membership) throw new Refusal(404, "Realm not found")
          const isOperator = membership.access === "operator"
          // The flow store's searches and ephemeral snapshots are reads sent as a POST: a viewer may run them.
          const flowQuery =
            (b === "flow-records" && method === "POST" && ["search", "summarize", "compare"].includes(nodeId ?? "") && !c) ||
            (b === "nodes" && method === "POST" && !!nodeId && c === "snapshot") ||
            (b === "policies" && method === "POST" && nodeId === "rules" && c === "simulate") ||
            (b === "jit-grants" && method === "POST" && nodeId === "requests" && !c) ||
            (b === "data" && method === "POST" && nodeId === "acls" && c === "simulate")
          const isAllowedRead =
            flowQuery ||
            (method === "GET" &&
            (!b ||
              b === "blocks" ||
              b === "quarantines" ||
              b === "policies" ||
              b === "jit-grants" ||
              b === "data" ||
              b === "telemetry" ||
              b === "flows" ||
              b === "renewals" ||
              b === "control-events" ||
              b === "control-events.csv" ||
              b === "inventory" ||
              b === "findings" ||
              (b === "flow-records" && (nodeId === "coverage" || !!nodeId)) ||
              (b === "nodes" &&
                (!nodeId ||
                  !c ||
                  c === "telemetry" ||
                  c === "in-band" ||
                  c === "metrics" ||
                  c === "flows" ||
                  (c === "manifest" && isOperator) ||
                  (c === "subnets" && isOperator)))))
          const operatorWrite =
            (b === "control-credentials" && method === "POST" && !nodeId) ||
            (b === "nodes" && method === "POST" && !!nodeId && c === "owner-account") ||
            (b === "findings" && method === "POST") ||
            (b === "policies" && ["POST", "PUT", "DELETE"].includes(method) && c !== "promote-to-block") ||
            (b === "jit-grants" && method === "POST" && nodeId !== "requests") ||
            (b === "data" && ["POST", "PUT", "DELETE"].includes(method)) ||
            (b === "nodes" &&
              ((method === "POST" && !nodeId) ||
                (method === "DELETE" && !!nodeId && (!c || c === "permanent")) ||
                (method === "PUT" && !!nodeId && c === "subnets") ||
                (method === "PATCH" && !!nodeId && !c)))
          // A viewer of the realm is refused what only its operators may do, as the API's `assertRealmAccess` refuses it.
          if (!isAllowedRead && operatorWrite && !isOperator)
            throw new Refusal(403, "Operator access on this sub-realm is required.")
          if (!isAllowedRead && !operatorWrite) throw new Refusal(403, "Forbidden resource")
        }
      }
    }
    if (caller.role !== "external-auditor") {
      // Two-branch Keycloak role check matching the API's RolesGuard: a manager of some realms holds a manager's.
      const required = allowedRoles(method, path)
      if (required !== undefined) {
        const callerRole = myMemberships ? "manager" : fixtureRole(caller.role)
        const effective = callerRole ? EFFECTIVE_ROLES[callerRole] : []
        if (required.length === 0 || !required.some((r) => effective.includes(r))) {
          throw new Refusal(403, "Forbidden resource")
        }
      }
    }

    const isUserOnly = caller.role === "user"
    const userOwnsNode = (n: ApiNode) => n.owner.subject === me.id
    const assertUserRealm = (realmId: string) => {
      if (isUserOnly && !nodes.some((n) => n.realmId === realmId && userOwnsNode(n))) {
        throw new Refusal(404, "Realm not found")
      }
    }
    const assertUserNode = (n: ApiNode) => {
      if (isUserOnly && !userOwnsNode(n)) throw new Refusal(404, "Node not found")
    }

    const scopedRealms = myMemberships?.map((m) => m.realmId) ?? null
    const scoped = caller.role === "scoped-manager"
    const person = scoped ? SCOPED_MANAGER_SESSION.username : me.username
    /** Who asks: the subject the API's rules compare with an owner or a maker. */
    const callerSubject = scoped ? SCOPED_MANAGER_SESSION.subject : me.id

    const agentCaller = () => {
      const tier = fixtureRole(caller.role)
      return {
        person,
        subject: callerSubject,
        admin: !scoped && tier === "admin",
        readsEveryone: !scoped && (tier === "admin" || tier === "auditor"),
        operates: myMemberships?.filter((m) => m.access === "operator").map((m) => m.realmId) ?? null,
        readable: scopedRealms,
        user: tier === "user",
      }
    }
    // A manager's reach, as the API's `RealmAccessService` draws it: the realms they operate (null: every one), and
    // the users they answer for, who own a node in one of them. Null for an admin or an auditor, who reach everyone.
    const reach =
      scoped || fixtureRole(caller.role) === "manager"
        ? (() => {
            const operated = scoped ? (myMemberships ?? []).filter((m) => m.access === "operator").map((m) => m.realmId) : null
            // `managedPeople`: who owns an active node there, or only revoked ones there and no active one anywhere;
            // `except`, as though that node were no one's.
            const peopleOf = (except?: string) => {
              const all = nodes.filter((n) => n.id !== except)
              const there = all.filter((n) => operated === null || operated.includes(n.realmId))
              const runs = new Set(all.filter((n) => n.status === "active").map((n) => n.owner.subject))
              const owners = new Set(
                there.filter((n) => n.status === "active" || !runs.has(n.owner.subject)).map((n) => n.owner.subject)
              )
              return accounts.filter((x) => owners.has(x.id) && x.role === "guardian-user")
            }
            return { operated, people: peopleOf(), peopleOf }
          })()
        : null
    /**
     * A service account a manager manages: privileges they may hand on, only realms they operate, and no other
     * person's AI agent (`serviceAccountBound`).
     */
    const bounded = (sa: { id?: string; scopes: readonly string[]; realmScope: string; realmIds: readonly string[] }) =>
      !reach ||
      ((sa.id === undefined || [null, callerSubject].includes(agents.ownerOf(sa.id))) &&
        sa.scopes.every((x) => MANAGER_DELEGATES.has(x)) &&
        (reach.operated === null ||
          (sa.realmScope === "specific" && sa.realmIds.length > 0 && sa.realmIds.every((r) => reach.operated!.includes(r)))))
    // `writesAll`: whose renewals and revocations the API takes, everyone's for an admin alone (`PkiController.mine`).
    const pkiWho = { name: person, mine: !!reach, writesAll: !scoped && fixtureRole(caller.role) === "admin" }

    if (a === "audit") {
      // Whose sign-ins a manager reads: the users of their realms, and their own (the API's `signInScope`).
      const signIns = reach ? new Set([...reach.people.map((x) => x.id), callerSubject]) : null
      const answer = audit(method, path.split("/").filter(Boolean), query, body, caller, signIns)
      if (answer === undefined) throw new Refusal(404, `No fixture for ${method} ${path}.`)
      return answer instanceof AuditFile ? new Download(answer.file) : answer
    }
    /**
     * A manager never hands away, or deletes, the node that keeps a user among their people while that user runs no
     * node anywhere else (the API's `assertKeepsOwner`). `next`: who it goes to; null before they are made, or deleting.
     */
    const keepsOwner = (node: ApiNode, next: string | null, deleting = false) => {
      const previous = node.owner.subject
      if (!reach || previous === next || previous === callerSubject) return
      if (!reach.people.some((x) => x.id === previous)) return
      if (reach.peopleOf(node.id).some((x) => x.id === previous)) return
      if (nodes.some((n) => n.id !== node.id && n.status === "active" && n.owner.subject === previous)) return
      throw new Refusal(
        409,
        deleting
          ? "This is the last node keeping its owner among your people: delete their account first."
          : "This is the last node keeping its owner among your people: revoke it instead, then delete their account."
      )
    }

    if (a === "agents" && !id && method === "GET") {
      const c = agentCaller()
      return agents.everyone(c).filter((x) => !reach || x.owner === c.subject || (x.account && bounded(x.account)))
    }
    // Its owner manages their agent's account as an admin does a service account (the API's `PATCH`/`DELETE
    // /agent/account`): the body first, as the API's pipe refuses it, then their agent, then the account.
    if (a === "agent" && id === "account" && !b && (method === "PATCH" || method === "DELETE")) {
      const input = method === "PATCH" ? serviceAccountChange(body) : null
      const caller = agentCaller()
      const own = agents.liveAccount(caller)
      if (input) {
        if (!UPDATE_SA_FIELDS.some((k) => input[k] !== undefined)) {
          throw new Refusal(400, "Specify at least one field to update.")
        }
        const nextRealmScope = input.realmScope ?? own.realmScope
        const nextRealmIds = input.realmIds !== undefined ? input.realmIds : nextRealmScope === "specific" ? own.realmIds : []
        const nextScopes = input.scopes ?? own.scopes
        validateServiceAccountRealmScope(nextRealmScope, nextRealmIds, nextScopes)
        changeServiceAccount(own.id, input, "owner")
      } else revokeServiceAccount(own)
      return agents.viewFor(caller)
    }
    if (a === "agent") {
      const answer = agents(method, path.split("/").filter(Boolean), query, body, agentCaller())
      if (answer === undefined) throw new Refusal(404, `No fixture for ${method} ${path}.`)
      return answer === NO_CONTENT ? new Answer(204, null) : answer
    }

    if (a === "findings" || (a === "realms" && (b === "findings" || b === "flow-records"))) {
      // The API's pipes first, then its access check, then its lookups: a report and the flow records look the
      // realm up (404 for none), every other route reads a finding of the realm, which answers 404 for none.
      findingsOf.check(method, path.split("/").filter(Boolean), body)
      // Every write of a realm's findings asks operator access, which a user never has (`assertRealmAccess`).
      if (isUserOnly && a === "realms" && b === "findings" && method === "POST")
        throw new Refusal(403, "Manager access is required for this action.")
      if (a === "realms" && (b === "flow-records" || (b === "findings" && method === "POST" && !nodeId))) realmOf(id)
      // A user reaches only the realms their nodes are in, as the API's realm scope holds them: another is not found.
      if (a === "realms") assertUserRealm(id)
      const answer = findingsOf(method, path.split("/").filter(Boolean), query, body, {
        readable: (realmId) => !scopedRealms || scopedRealms.includes(realmId),
        person,
        // A user reads what concerns their own nodes alone, as the API's `nodeOwnerOf` holds them.
        ...(isUserOnly ? { owns: (nodeId: string) => nodes.some((n) => n.id === nodeId && userOwnsNode(n)) } : {}),
      })
      if (answer === undefined) throw new Refusal(404, `No fixture for ${method} ${path}.`)
      return answer
    }

    if (a === "data" && id === "cluster" && method === "GET") {
      if (isUserOnly) throw new Refusal(403, "Forbidden resource")
      const operatedRealmIds: ReadonlySet<string> | "all" =
        !scoped && fixtureRole(caller.role) === "admin" ? "all" : new Set()
      return dataApi.clusterHealth(scopedRealms ?? null, operatedRealmIds)
    }
    if (a === "data" && (id === "audit" || id === "audit.csv") && method === "GET") {
      const ownedIds = isUserOnly ? new Set(nodes.filter((n) => userOwnsNode(n)).map((n) => n.id)) : null
      const realmIds = isUserOnly
        ? [...new Set(nodes.filter((n) => userOwnsNode(n)).map((n) => n.realmId))]
        : scopedRealms ?? null
      if (id === "audit.csv") return dataAuditCsvDownload(realmIds, query, ownedIds)
      return dataApi.queryAudit(realmIds, query, ownedIds)
    }

    if (a === "pki") {
      const answer = pki(method, path.split("/").filter(Boolean), query, body, pkiWho)
      return answer instanceof PkiFile ? new Download(answer.file) : answer
    }

    if (a === "idp") {
      return idpApi.handle(
        method,
        path.split("/").filter(Boolean),
        query,
        body,
        pkiWho.writesAll,
      )
    }

    if (a === "guardian" && id === "checklist") {
      if (method === "GET" && !b) {
        return { items: [...checklistRecords.values()] }
      }
      if (method === "POST" && b === "bootstrap-admin" && nodeId === "replace") {
        const input = body as {
          bootstrapUsername?: string
          bootstrapPassword?: string
          username?: string
          password?: string
        }
        const bootUser = (input.bootstrapUsername || "bootstrap-admin").trim()
        const newUser = (input.username || "").trim()
        if (!input.bootstrapPassword) throw new Refusal(400, "Enter the bootstrap-admin password.")
        if (newUser.length < 3) throw new Refusal(400, "Break-glass username must be at least 3 characters.")
        if (newUser.toLowerCase() === bootUser.toLowerCase()) {
          throw new Refusal(400, "The permanent break-glass username must differ from the bootstrap admin username.")
        }
        if ((input.password || "").length < 15) {
          throw new Refusal(400, "Break-glass password must be at least 15 characters.")
        }
        const rec: ApiStackChecklistRecord = {
          key: "bootstrap-admin",
          note: `Replaced ${bootUser} with break-glass administrator ${newUser} (TOTP required at first sign-in).`,
          completedByUsername: me.username,
          completedAt: stamp(),
        }
        checklistRecords.set("bootstrap-admin", rec)
        return { ...rec, breakGlassUsername: newUser, bootstrapDisabled: true }
      }
      if (method === "POST" && (b === "bootstrap-admin" || b === "idp-outage") && nodeId === "attest") {
        const input = (body ?? {}) as { note?: string }
        const rec: ApiStackChecklistRecord = {
          key: b,
          note: (input.note ?? "").trim(),
          completedByUsername: me.username,
          completedAt: stamp(),
        }
        checklistRecords.set(b, rec)
        return rec
      }
      if (method === "DELETE" && (b === "bootstrap-admin" || b === "idp-outage") && !nodeId) {
        checklistRecords.delete(b)
        return new Answer(204, null)
      }
      throw new Refusal(404, `No fixture for ${method} ${path}.`)
    }

    if (method === "GET" && a === "guardian" && !id) {
      const guardianStatus = (overrides: Record<string, unknown> = {}) => ({
        adopted: DEPLOYMENT.credential === "adopted",
        nodeCredentialDays: DEPLOYMENT.nodeCredentialDays,
        delegationDays: DEPLOYMENT.delegationDays,
        renewalLeadDays: DEPLOYMENT.renewalLeadDays,
        recordRetentionDays: DEPLOYMENT.recordRetentionDays,
        credentialRefused: DEPLOYMENT.credentialRefused,
        credentialUnchecked: DEPLOYMENT.credentialUnchecked,
        guardianId: DEPLOYMENT.guardianId,
        guardianName: DEPLOYMENT.name,
        realmId: realms.find((r) => r.depth === 0)?.realmId,
        parent: DEPLOYMENT.parent,
        pathLen: DEPLOYMENT.pathLen,
        notAfter: DEPLOYMENT.credentialNotAfter ?? undefined,
        severedAt: DEPLOYMENT.severedAt,
        renewal: DEPLOYMENT.upstream === "failing" ? "failed" : DEPLOYMENT.upstream,
        cut: DEPLOYMENT.cut,
        lastRenewalAt: DEPLOYMENT.lastRenewalAt,
        lastRenewalError: DEPLOYMENT.lastRenewalError,
        control: DEPLOYMENT.control,
        powers: DEPLOYMENT.powers,
        quotas: isUserOnly ? null : DEPLOYMENT.quotas,
        ...overrides,
      })

      // The delegation above is an admin's to run and an auditor's to read: every manager gets the summary.
      const scoped = isUserOnly || caller.role === "scoped-manager" || caller.role === "manager"
      if (scoped) {
        if (DEPLOYMENT.credential !== "adopted") {
          return {
            adopted: false,
            nodeCredentialDays: DEPLOYMENT.nodeCredentialDays,
            delegationDays: DEPLOYMENT.delegationDays,
            renewalLeadDays: DEPLOYMENT.renewalLeadDays,
            recordRetentionDays: DEPLOYMENT.recordRetentionDays,
            credentialRefused: null,
            credentialUnchecked: null,
          }
        }
        return guardianStatus({
          adopted: true,
          credentialRefused: null,
          credentialUnchecked: null,
          guardianId: "",
          realmId: "",
          parent: "",
          pathLen: 0,
          notAfter: "",
          severedAt: null,
          renewal: "offline",
          lastRenewalAt: null,
          lastRenewalError: null,
        })
      }
      return guardianStatus()
    }

    if (method === "POST" && a === "guardian" && id === "renew") {
      if (DEPLOYMENT.upstream === "offline") {
        throw new Refusal(409, "Offline deployment: replace secrets/guardian_credential and restart the API.")
      }
      return {
        adopted: true,
        nodeCredentialDays: DEPLOYMENT.nodeCredentialDays,
        delegationDays: DEPLOYMENT.delegationDays,
        renewalLeadDays: DEPLOYMENT.renewalLeadDays,
        recordRetentionDays: DEPLOYMENT.recordRetentionDays,
        credentialRefused: null,
        credentialUnchecked: null,
        guardianId: DEPLOYMENT.guardianId,
        guardianName: DEPLOYMENT.name,
        realmId: realms.find((r) => r.depth === 0)?.realmId,
        parent: DEPLOYMENT.parent,
        pathLen: DEPLOYMENT.pathLen,
        notAfter: DEPLOYMENT.credentialNotAfter ?? undefined,
        severedAt: DEPLOYMENT.severedAt,
        renewal: "online",
        cut: false,
        lastRenewalAt: new Date(getNow()).toISOString(),
        lastRenewalError: null,
        control: DEPLOYMENT.control,
        powers: DEPLOYMENT.powers,
        quotas: DEPLOYMENT.quotas,
      }
    }

    if (method === "GET" && a === "defence" && (id === "overview" || id === "protections" || id === "catches")) {
      if (isUserOnly) throw new Refusal(403, "Forbidden resource")
      const now = getNow()
      const at = (minsAgo: number) => new Date(now - minsAgo * 60_000).toISOString()
      const realmFilter = id === "protections" || id === "catches" ? query.get("realm") : null
      const allowed = scopedRealms ? new Set(scopedRealms) : null
      const anchorOf = (nodeId: string) => nodes.find((n) => n.id === nodeId)?.anchorId ?? null
      const allCatches: Array<{
        id: string
        at: string
        nodeId: string
        nodeName: string
        realmId: string
        mechanism: "canary" | "tarpit" | "mirage" | "host-defense"
        peer: string | null
        stage: string
        reason: string | null
        ruleId: string | null
        count: number
        probeDetail: string | null
        payloadSample: string | null
        severity: "critical" | "high" | "medium"
        sourceAddr: string
        dst: string
        proto: string
        summary: string
        detail: string
        actionTaken: string
        findingId: null
      }> = [
        {
          id: "cat-101",
          at: at(6),
          nodeId: "n-gateway-1",
          nodeName: "gateway-1",
          realmId: "office",
          mechanism: "canary",
          peer: null,
          stage: "policy",
          reason: "canary",
          ruleId: "can-gw1-smb",
          count: 1,
          probeDetail: "SMB tree connect \\\\IPC$ share probe",
          payloadSample: "SMB2 NEGOTIATE dialect=0x0311 host=decoy-fileshare\\r\\nTREE_CONNECT \\\\10.20.0.250\\IPC$",
          severity: "critical",
          sourceAddr: "10.20.0.44",
          dst: "10.20.0.250:445",
          proto: "TCP",
          summary: "SMB NTLM negotiate probe hit decoy canary",
          detail: "Peer attempted unauthenticated SMB2 negotiate against decoy share. Auto-quarantine triggered for 60 min.",
          actionTaken: "Quarantined (60m)",
          findingId: null,
        },
        {
          id: "cat-102",
          at: at(19),
          nodeId: "n-gateway-1",
          nodeName: "gateway-1",
          realmId: "office",
          mechanism: "tarpit",
          peer: anchorOf("n-gateway-1"),
          stage: "policy",
          reason: "tarpit",
          ruleId: "tp-gw1-ssh",
          count: 4,
          probeDetail: "SSH-2.0-OpenSSH_8.9 banner trickle",
          payloadSample: "SSH-2.0-OpenSSH_8.9p1 Ubuntu-3ubuntu0.6\\r\\n",
          severity: "high",
          sourceAddr: "198.51.100.74",
          dst: "10.20.0.1:2222",
          proto: "TCP",
          summary: "SSH credential scanner stalled in tarpit for 4m 18s",
          detail: "OpenSSH-like banner trickled 142 bytes before remote scanner dropped TCP session.",
          actionTaken: "Held & stalled",
          findingId: null,
        },
        {
          id: "cat-103",
          at: at(42),
          nodeId: "n-uplink-1",
          nodeName: "uplink-1",
          realmId: "field",
          mechanism: "mirage",
          peer: anchorOf("n-uplink-1"),
          stage: "policy",
          reason: "mirage",
          ruleId: "mir-up1",
          count: 14,
          probeDetail: "GET /v2/keys/admin HTTP/1.1",
          payloadSample: "GET /v2/keys/admin HTTP/1.1\\r\\nHost: decoy\\r\\nUser-Agent: masscan/1.3\\r\\n\\r\\n",
          severity: "high",
          sourceAddr: "10.30.0.19",
          dst: "10.30.0.240/28",
          proto: "TCP",
          summary: "Sequential port sweep probed 14 mirage hosts",
          detail: "SYN scan swept ports 22, 80, 443, 3306, and 5432 across decoy range 10.30.0.240/28.",
          actionTaken: "Captured & logged",
          findingId: null,
        },
        {
          id: "cat-104",
          at: at(88),
          nodeId: "n-gateway-1",
          nodeName: "gateway-1",
          realmId: "office",
          mechanism: "host-defense",
          peer: null,
          stage: "host_defense",
          reason: "host-defense",
          ruleId: "cli-rdp-decoy",
          count: 2,
          probeDetail: "RDP X.224 Connection Request (mstshash=admin)",
          payloadSample: "Cookie: mstshash=admin\\r\\nRDP_NEG_REQ flags=0x00 proto=HYBRID_EX",
          severity: "medium",
          sourceAddr: "192.168.20.118",
          dst: "192.168.20.250:3389",
          proto: "TCP",
          summary: "Underlay RDP probe on host-defence decoy",
          detail: "Internal subnet workstation sent RDP X.224 connection request to unassigned underlay decoy IP.",
          actionTaken: "Blackholed + alert",
          findingId: null,
        },
        {
          id: "cat-105",
          at: at(154),
          nodeId: "n-rugged-02",
          nodeName: "rugged-02",
          realmId: "field",
          mechanism: "canary",
          peer: null,
          stage: "policy",
          reason: "canary",
          ruleId: "can-rg2-ssh",
          count: 1,
          probeDetail: "SSH-2.0-libssh_0.10.6 client greeting",
          payloadSample: "SSH-2.0-libssh_0.10.6\\r\\n",
          severity: "high",
          sourceAddr: "10.30.0.15",
          dst: "10.30.0.11:22022",
          proto: "TCP",
          summary: "Unexpected SSH handshake to field canary port",
          detail: "Single SSH client greeting recorded from field node; no valid key offered.",
          actionTaken: "Alert raised",
          findingId: null,
        },
        {
          id: "cat-106",
          at: at(235),
          nodeId: "n-gateway-1",
          nodeName: "gateway-1",
          realmId: "office",
          mechanism: "tarpit",
          peer: anchorOf("n-gateway-1"),
          stage: "policy",
          reason: "tarpit",
          ruleId: "tp-gw1-ssh",
          count: 1,
          probeDetail: null,
          payloadSample: null,
          severity: "medium",
          sourceAddr: "203.0.113.91",
          dst: "10.20.0.1:2222",
          proto: "TCP",
          summary: "Automated banner grabber stalled for 1m 52s",
          detail: "Remote scanner timed out after receiving 48 bytes from ssh-slow tarpit.",
          actionTaken: "Held & stalled",
          findingId: null,
        },
      ]
      const scopedIds =
        realmFilter && realmFilter !== "all"
          ? allowed
            ? allowed.has(realmFilter)
              ? [realmFilter]
              : []
            : [realmFilter]
          : scopedRealms ?? null
      const livePolicies = policiesApi.listActiveDefense(scopedIds)
      const ruleOwners = new Map<string, string>()
      const registerOwner = (p: (typeof livePolicies)[number], ruleId: string) => {
        let ownerKey: string
        if (p.kind === "canary") {
          const scope = !p.targetKey ? "" : p.targetNodeId
          if (scope === null) return
          ownerKey = `${p.realmId}:canary:${scope}:${ruleId}`
        } else {
          if (!p.targetKey) return
          ownerKey = `${p.realmId}:${p.kind}:${p.targetKey.toLowerCase()}:${ruleId}`
        }
        if (!ruleOwners.has(ownerKey)) ruleOwners.set(ownerKey, p.id)
      }
      for (const p of livePolicies) {
        const spec = p.spec as Record<string, unknown>
        if (typeof spec.id === "string" && spec.id) registerOwner(p, spec.id)
        if (Array.isArray(spec.rules)) {
          for (const r of spec.rules as Record<string, unknown>[]) {
            if (typeof r?.id === "string" && r.id) registerOwner(p, r.id)
          }
        }
      }
      const catchesSet = scopedIds ? new Set(scopedIds) : null
      const catches = catchesSet ? allCatches.filter((c) => catchesSet.has(c.realmId)) : allCatches
      const stripCatch = ({ peer: _peer, ...c }: (typeof allCatches)[number]) => {
        void _peer
        return c
      }
      if (id === "catches") {
        const nodeFilter = query.get("node") ?? ""
        const rawLimitParam = query.get("limit")
        let limit = 50
        if (rawLimitParam !== null) {
          const parsed = rawLimitParam.trim() === "" ? Number.NaN : Number(rawLimitParam)
          if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
            throw new Refusal(400, "limit must be an integer between 1 and 100.")
          }
          limit = parsed
        }
        const filtered = nodeFilter ? catches.filter((c) => c.nodeId === nodeFilter) : catches
        return {
          catches: filtered.slice(0, limit).map(stripCatch),
        } satisfies ApiDefenceCatchesData
      }
      const policyCatchCountMap = new Map<string, number>()
      const scopeCatchCountMap = new Map<string, number>()
      const catchesByNode24h: Record<string, number> = {}
      const cliMap = new Map<
        string,
        { realmId: string; nodeId: string; nodeName: string; ruleId: string; dst: string; lastSeenAt: string; catches24h: number }
      >()
      for (const c of catches) {
        if (c.mechanism === "host-defense") {
          if (c.ruleId) {
            const key = `${c.realmId}:${c.nodeId}:${c.ruleId}`
            const existing = cliMap.get(key)
            if (existing) {
              existing.catches24h += 1
              if (c.at > existing.lastSeenAt) {
                existing.lastSeenAt = c.at
                existing.dst = c.dst
              }
            } else {
              cliMap.set(key, {
                realmId: c.realmId,
                nodeId: c.nodeId,
                nodeName: c.nodeName,
                ruleId: c.ruleId,
                dst: c.dst,
                lastSeenAt: c.at,
                catches24h: 1,
              })
            }
          }
        } else {
          if (c.ruleId) {
            const ownerId =
              c.mechanism === "canary"
                ? (ruleOwners.get(`${c.realmId}:canary:${c.nodeId}:${c.ruleId}`) ??
                  ruleOwners.get(`${c.realmId}:canary::${c.ruleId}`))
                : c.peer
                  ? ruleOwners.get(`${c.realmId}:${c.mechanism}:${c.peer.toLowerCase()}:${c.ruleId}`)
                  : undefined
            if (ownerId) {
              policyCatchCountMap.set(ownerId, (policyCatchCountMap.get(ownerId) ?? 0) + 1)
            }
          } else if (c.mechanism === "canary") {
            const nk = `${c.realmId}:canary:${c.nodeId}`
            const rk = `${c.realmId}:canary:`
            scopeCatchCountMap.set(nk, (scopeCatchCountMap.get(nk) ?? 0) + 1)
            scopeCatchCountMap.set(rk, (scopeCatchCountMap.get(rk) ?? 0) + 1)
          } else if (c.peer) {
            const pk = `${c.realmId}:${c.mechanism}:${c.peer.toLowerCase()}`
            scopeCatchCountMap.set(pk, (scopeCatchCountMap.get(pk) ?? 0) + 1)
          }
        }
        catchesByNode24h[c.nodeId] = (catchesByNode24h[c.nodeId] ?? 0) + 1
      }
      const hostDefenseByNode: Record<string, NodeHostDefenseMetrics> = {}
      const gw1 = nodes.find((n) => n.id === "n-gateway-1")
      if (gw1 && (!catchesSet || catchesSet.has(gw1.realmId))) {
        hostDefenseByNode[gw1.id] = { bindings: 2, activeConnections: 1, hitsTotal: 14 }
      }
      const guardianBindings: ApiDefenceBinding[] = livePolicies.map((p) => {
        const node = p.targetNodeId ? nodes.find((n) => n.id === p.targetNodeId) : undefined
        const spec = p.spec as Record<string, unknown>
        const asStr = (v: unknown, fb = "") => (typeof v === "string" && v.trim() ? v.trim() : fb)
        const asNumStr = (v: unknown, fb = "") => (typeof v === "number" && Number.isFinite(v) ? String(v) : asStr(v, fb))
        let target = "Realm-wide"
        const config: { k: string; v: string }[] = []
        if (p.kind === "tarpit") {
          const pMin = asNumStr(spec.portMin)
          const pMax = asNumStr(spec.portMax)
          target = `${asStr(spec.dstPrefix, "0.0.0.0/0")}:${pMin && pMax && pMin !== pMax ? `${pMin}-${pMax}` : pMin || "any"}`
          if (spec.mode) config.push({ k: "Mode", v: asStr(spec.mode) })
          if (spec.banner) config.push({ k: "Banner", v: asStr(spec.banner) })
          if (spec.trickleIntervalMs) config.push({ k: "Trickle", v: `${asNumStr(spec.trickleIntervalMs)} ms` })
          if (spec.windowSize) config.push({ k: "Window", v: `${asNumStr(spec.windowSize)} bytes` })
          if (spec.jitterPct) config.push({ k: "Jitter", v: `${asNumStr(spec.jitterPct)}%` })
        } else if (p.kind === "mirage") {
          const prefixes = Array.isArray(spec.prefixes) ? spec.prefixes.map(String) : []
          target = prefixes.join(", ") || "Realm-wide"
          if (spec.personaMix) config.push({ k: "Personas", v: asStr(spec.personaMix) })
          if (spec.densityPct) config.push({ k: "Density", v: `${asNumStr(spec.densityPct)}%` })
          if (Array.isArray(spec.ports) && spec.ports.length) config.push({ k: "Open ports", v: spec.ports.map(String).join(", ") })
          if (spec.dnsZone) config.push({ k: "DNS zone", v: asStr(spec.dnsZone) })
        } else if (p.kind === "canary") {
          const rules = Array.isArray(spec.rules) ? (spec.rules as Record<string, unknown>[]) : []
          const first = rules[0]
          target = first ? `${asStr(first.dstPrefix, "decoy")}:${asNumStr(first.portMin, "any")}` : "Canary rule set"
          config.push({ k: "Rules", v: String(rules.length) })
          if (first?.action) config.push({ k: "Action", v: asStr(first.action) })
          if (first?.autoQuarantine !== undefined) {
            config.push({
              k: "Auto-quarantine",
              v: first.autoQuarantine ? `Yes · ${asNumStr(first.autoQuarantineTtlSec, "3600")} s` : "Alert only",
            })
          }
        } else if (p.kind === "freeze-egress") {
          const allowedPrefixes = Array.isArray(spec.allowPrefixes) ? spec.allowPrefixes.map(String) : []
          target = "Egress frozen"
          config.push({ k: "Reason", v: asStr(spec.reason, "Containment") })
          config.push({ k: "ICMP reply", v: spec.sendIcmp ? "Enabled" : "Silent drop" })
          config.push({ k: "Allowlist", v: allowedPrefixes.length ? allowedPrefixes.join(", ") : "None" })
        } else if (p.kind === "redirect") {
          const rules = Array.isArray(spec.rules) ? (spec.rules as Record<string, unknown>[]) : []
          const first = rules[0]
          target = first ? asStr(first.dstPrefix, "Redirect rule") : asStr(spec.dstPrefix, "Redirect rule")
          config.push({ k: "Honeypot port", v: asNumStr(first?.honeypotPort ?? spec.honeypotPort, "—") })
          config.push({ k: "Fallback", v: asStr(first?.fallback ?? spec.fallback, "drop") })
        }
        const { status: ttlStatus, ttlLabel, ttlPct } = computeBindingTtl(p.notAfter ?? null, p.createdAt, now)
        const fallbackKey =
          p.kind === "canary"
            ? !p.targetKey
              ? `${p.realmId}:canary:`
              : node
                ? `${p.realmId}:canary:${node.id}`
                : null
            : p.targetKey
              ? `${p.realmId}:${p.kind}:${p.targetKey.toLowerCase()}`
              : null
        const ruleIdSet = new Set<string>()
        if (typeof spec.id === "string" && spec.id) ruleIdSet.add(spec.id)
        if (Array.isArray(spec.rules)) {
          for (const r of spec.rules as Record<string, unknown>[]) {
            if (typeof r?.id === "string" && r.id) ruleIdSet.add(r.id)
          }
        }
        const ruleIds = [...ruleIdSet]
        return {
          id: p.id,
          nodeId: node?.id ?? "",
          nodeName: node?.name ?? (p.targetKey ? p.targetKey.slice(0, 12) : "Realm-wide"),
          realmId: p.realmId,
          kind: p.kind as DefenceMechanism,
          layer: "active",
          scope: p.targetKey ? "node" : "realm",
          title: p.name,
          source: "guardian",
          managed: true,
          ...(ruleIds.length > 0 ? { ruleIds } : {}),
          status: ttlStatus,
          target,
          config,
          notAfter: p.notAfter ?? null,
          ttlLabel,
          ttlPct,
          catches24h:
            (policyCatchCountMap.get(p.id) ?? 0) +
            (fallbackKey ? (scopeCatchCountMap.get(fallbackKey) ?? 0) : 0),
        }
      })
      const observedByNode = new Map<string, number>()
      const cliBindings: ApiDefenceBinding[] = [...cliMap.values()].map((cb) => {
        observedByNode.set(cb.nodeId, (observedByNode.get(cb.nodeId) ?? 0) + 1)
        const m = hostDefenseByNode[cb.nodeId]
        return {
          id: `cli:${cb.nodeId}:${cb.ruleId}`,
          nodeId: cb.nodeId,
          nodeName: cb.nodeName,
          realmId: cb.realmId,
          kind: "host-defense",
          layer: "host",
          scope: "node",
          title: cb.ruleId,
          source: "cli",
          managed: false,
          bindingId: cb.ruleId,
          cliScope: "host",
          cliInspectCmd: "conflux host-defense",
          ...(SAFE_BINDING_ID.test(cb.ruleId) ? { cliRemoveCmd: `conflux host-defense -remove ${cb.ruleId}` } : {}),
          status: "active",
          target: cb.dst,
          config: [
            { k: "Binding ID", v: cb.ruleId },
            { k: "Source", v: "Node CLI" },
            ...(m ? [{ k: "Node active connections", v: String(m.activeConnections) }] : []),
          ],
          notAfter: null,
          ttlLabel: "CLI-managed",
          ttlPct: 100,
          catches24h: cb.catches24h,
          lastSeenAt: cb.lastSeenAt,
          ...(m ? { activeConnections: m.activeConnections } : {}),
        }
      })
      for (const [nodeId, m] of Object.entries(hostDefenseByNode)) {
        const obs = observedByNode.get(nodeId) ?? 0
        const unobserved = Math.max(0, m.bindings - obs)
        if (unobserved <= 0) continue
        const n = nodes.find((x) => x.id === nodeId)
        if (!n) continue
        cliBindings.push({
          id: `cli-live:${nodeId}`,
          nodeId,
          nodeName: n.name,
          realmId: n.realmId,
          kind: "host-defense",
          layer: "host",
          scope: "node",
          title: obs > 0
            ? `${unobserved} additional CLI host-defence ${unobserved === 1 ? "binding" : "bindings"}`
            : `${unobserved} active CLI host-defence ${unobserved === 1 ? "binding" : "bindings"}`,
          source: "cli",
          managed: false,
          cliScope: "host",
          cliInspectCmd: "conflux host-defense",
          status: "active",
          target: "Host underlay",
          config: [
            { k: "Live bindings", v: String(m.bindings) },
            { k: "Observed via hits", v: String(obs) },
            { k: "Active connections", v: String(m.activeConnections) },
            { k: "Lifetime hits", v: String(m.hitsTotal) },
          ],
          notAfter: null,
          ttlLabel: "CLI-managed",
          ttlPct: 100,
          catches24h: 0,
          lastSeenAt: null,
          activeConnections: m.activeConnections,
          cliBindingCount: unobserved,
        })
      }
      const suspectNode = nodes.find((x) => x.id === "n-gateway-1")
      const suspectHasGuardianFreeze =
        suspectNode !== undefined &&
        livePolicies.some(
          (p) =>
            p.realmId === suspectNode.realmId &&
            p.kind === "freeze-egress" &&
            (p.targetNodeId === suspectNode.id ||
              (p.targetKey && p.targetKey.toLowerCase() === suspectNode.anchorId.toLowerCase())),
        )
      const overlayCliBindings: ApiDefenceBinding[] =
        suspectNode &&
        !suspectHasGuardianFreeze &&
        (!allowed || allowed.has(suspectNode.realmId)) &&
        (!realmFilter || realmFilter === "all" || realmFilter === suspectNode.realmId)
          ? [
              {
                id: `cli-wire:${suspectNode.realmId}:freeze-egress:${suspectNode.anchorId}`,
                nodeId: suspectNode.id,
                nodeName: suspectNode.name,
                realmId: suspectNode.realmId,
                kind: "freeze-egress",
                layer: "active",
                scope: "node",
                title: "CLI freeze egress (cli-freeze-gateway-1)",
                source: "cli",
                managed: false,
                bindingId: "cli-freeze-gateway-1",
                ruleIds: ["cli-freeze-gateway-1"],
                cliScope: "overlay",
                cliInspectCmd: "conflux active-defense -kind freeze-egress",
                ...(ANCHOR_ID.test(suspectNode.anchorId)
                  ? { cliRemoveCmd: `conflux active-defense -delete -kind freeze-egress -suspect ${suspectNode.anchorId}` }
                  : {}),
                status: "active",
                target: "Egress frozen",
                config: [
                  { k: "Reason", v: "incident-42" },
                  { k: "ICMP reply", v: "Silent drop" },
                  { k: "Allowlist", v: "None" },
                  { k: "Source", v: "Overlay CLI" },
                ],
                notAfter: new Date(now + 120 * 60_000).toISOString(),
                ttlLabel: "Ends in 2h 0m",
                ttlPct: 65,
                catches24h: 0,
                lastSeenAt: null,
              },
            ]
          : []
      const bindings = [...guardianBindings, ...overlayCliBindings, ...cliBindings]

      if (id === "protections") {
        const q = (query.get("q") ?? "").trim().toLowerCase()
        const rawLayer = query.get("layer") ?? "all"
        const layer = rawLayer === "active" || rawLayer === "host" ? rawLayer : "all"
        const kind = query.get("kind") ?? ""
        const source = query.get("source") ?? "all"
        const nodeFilter = query.get("node") ?? ""
        const sort = query.get("sort") ?? "catches_desc"
        const page = Math.max(1, Number(query.get("page") ?? 1) || 1)
        const pageSize = Math.min(100, Math.max(1, Number(query.get("pageSize") ?? 20) || 20))
        const layerCounts = {
          active: bindings.filter((b) => b.layer === "active").length,
          host: bindings.filter((b) => b.layer === "host").length,
        }
        const baseFiltered = bindings.filter((b) => {
          if (layer !== "all" && b.layer !== layer) return false
          if (kind && b.kind !== kind) return false
          if (nodeFilter && b.nodeId !== nodeFilter) return false
          if (q && ![b.title, b.bindingId ?? "", b.nodeName, b.target, b.kind].join(" ").toLowerCase().includes(q)) return false
          return true
        })
        const counts = {
          all: baseFiltered.length,
          guardian: baseFiltered.filter((b) => b.source === "guardian").length,
          cli: baseFiltered.filter((b) => b.source === "cli").length,
        }
        const sourceFiltered = source !== "all" ? baseFiltered.filter((b) => b.source === source) : baseFiltered
        const sorted = [...sourceFiltered].sort((x, y) => {
          if (sort === "catches_asc") return x.catches24h - y.catches24h || x.title.localeCompare(y.title) || x.id.localeCompare(y.id)
          if (sort === "title_asc") return x.title.localeCompare(y.title) || x.id.localeCompare(y.id)
          if (sort === "title_desc") return y.title.localeCompare(x.title) || x.id.localeCompare(y.id)
          return y.catches24h - x.catches24h || x.title.localeCompare(y.title) || x.id.localeCompare(y.id)
        })
        const start = (page - 1) * pageSize
        return {
          items: sorted.slice(start, start + pageSize),
          total: sorted.length,
          page,
          pageSize,
          counts,
          layerCounts,
          hostDefenseByNode,
        } satisfies ApiDefenceProtectionsData
      }

      return {
        bindings,
        catches: catches.map(stripCatch),
        totalCatches24h: catches.length,
        catchesByNode24h,
        hostDefenseByNode,
      } satisfies ApiDefenceOverviewData
    }

    // Not ready is 503 with the same body, as the API answers it, so the console
    // reads what is down off a failed answer here too.
    if (method === "GET" && a === "health" && id === "ready") {
      const up = DEPLOYMENT.signer === "up"
      return new Answer(up ? 200 : 503, {
        status: up ? "up" : "down",
        checks: { database: { status: "up", latencyMs: 3 }, jwks: { status: "up", latencyMs: 14 }, anchord: { status: up ? "up" : "down" } },
      })
    }

    if (method === "GET" && a === "auth" && id === "me") {
      const role = fixtureRole(caller.role)
      const effective = role ? EFFECTIVE_ROLES[role] : []
      return {
        subject: me.id,
        username: SESSION.username,
        roles: effective.map((r) => ROLE_LADDER.find((x) => x.role === r)!.id),
        kind: "human",
        realmScope: role === "user" ? "owned-nodes" : role ? "all" : "none",
        onboarding: onboardingOf(caller.role),
      }
    }
    if (method === "PUT" && path === "/auth/me/onboarding") return answerOnboarding(caller.role, body)

    if (a === "accounts") return accountsRoute(method, id, b, query, body, reach && { person, people: reach.people })

    if (a === "service-accounts") {
      const mcpUrl = `${DEPLOYMENT.apiUrl.replace(/\/+$/, "")}/mcp`
      const tokenUrl = `${DEPLOYMENT.keycloakUrl.replace(/\/+$/, "")}/realms/guardian/protocol/openid-connect/token`
      const availableScopes = SERVICE_ACCOUNT_SCOPES
      const catalogue = [...SERVICE_ACCOUNT_RESOURCE_CATALOGUE]
      if (!id && method === "GET") {
        return {
          mcpUrl,
          tokenUrl,
          // A manager is offered only the privileges they hold to give.
          availableScopes: reach ? availableScopes.filter((x) => MANAGER_DELEGATES.has(x)) : availableScopes,
          catalogue,
          serviceAccounts: serviceAccounts.filter(bounded),
        }
      }
      // A manager's: the records of the accounts they manage.
      const saRecord = reach
        ? serviceAccountEvents.filter((e) => serviceAccounts.some((x) => x.id === e.serviceAccountId && bounded(x)))
        : serviceAccountEvents
      if (id === "events" && !b && method === "GET") {
        return fixturePage(saRecord, query)
      }
      if (id === "events.csv" && !b && method === "GET") {
        return new Download({
          type: "text/csv; charset=utf-8",
          filename: fixtureCsvName("service-account-events", query),
          text: fixtureCsv(
            ["at", "actor", "action", "name", "client_id", "outcome", "detail", "error", "source_addr"],
            saRecord,
            query,
            (e) => [
              e.at,
              e.actor,
              e.action,
              e.name,
              e.clientId,
              e.outcome,
              e.detail ? JSON.stringify(e.detail) : "",
              e.error ?? "",
              e.sourceAddr ?? "",
            ]
          ),
        })
      }
      const beyond =
        "A manager gives a service account only the realms they operate and the privileges they hold; PKI, TLS endpoints and audit records are an admin’s to give."
      if (!id && method === "POST") {
        const ask = serviceAccountCreate(body)
        validateServiceAccountRealmScope(ask.realmScope, ask.realmIds ?? [], ask.scopes)
        if (!bounded({ scopes: ask.scopes, realmScope: ask.realmScope, realmIds: ask.realmIds ?? [] }))
          throw new Refusal(403, beyond)
        const made = createServiceAccount(ask, person)
        return new Answer(201, { ...made, mcpUrl, tokenUrl })
      }
      const existing = serviceAccounts.find((s) => s.id === id && bounded(s))
      if (id && !b && method === "PATCH") {
        // The API's pipe answers the body before the account is looked up, and assertSomeChange runs before requireRow.
        const change = serviceAccountChange(body)
        if (!UPDATE_SA_FIELDS.some((k) => change[k] !== undefined)) {
          throw new Refusal(400, "Specify at least one field to update.")
        }
        if (!existing) throw new Refusal(404, "Service account not found")
        if (existing.revoked) throw new Refusal(409, "This service account has been revoked and cannot be modified.")
        const nextRealmScope = change.realmScope ?? existing.realmScope
        const nextRealmIds = change.realmIds !== undefined ? change.realmIds : nextRealmScope === "specific" ? existing.realmIds : []
        const nextScopes = change.scopes ?? existing.scopes
        validateServiceAccountRealmScope(nextRealmScope, nextRealmIds, nextScopes)
        if (
          !bounded({
            id: existing.id,
            scopes: nextScopes,
            realmScope: nextRealmScope,
            realmIds: nextRealmIds,
          })
        )
          throw new Refusal(403, beyond)
        if (nextRealmScope === "owned-nodes" && existing.realmScope !== "owned-nodes" && !agents.ownerOf(existing.id)) {
          throw new Refusal(400, "Only a person’s AI agent is bounded to its owner’s nodes.")
        }
        // An admin's change is an admin's; anyone else reaches only their own agent among people's, so theirs is its owner's.
        return changeServiceAccount(id, change, reach ? "owner" : "admin")
      }
      if (!existing) throw new Refusal(404, "Service account not found")
      if (id && !b && method === "GET") return existing
      if (id && b === "rotate" && method === "POST") return rotateServiceAccount(id)
      if (id && !b && method === "DELETE") {
        revokeServiceAccount(existing)
        return new Answer(204, null)
      }
      throw new Refusal(404, `No fixture for ${method} /service-accounts.`)
    }

    // /conflux: the builds this guardian hands its machines, and an admin's check for a newer one.
    if (a === "conflux") {
      if (!id && method === "GET") return conflux
      if (id === "check" && method === "POST") {
        conflux = { ...conflux, status: { ...conflux.status, checkedAt: stamp() } }
        return { changed: false, anchordRestarted: false, status: conflux.status }
      }
      if (id && method === "GET") {
        if (id === "SHA256SUMS") {
          const sums = conflux.binaries.map((x) => `${x.sha256}  ${x.name}`).join("\n")
          return new Download({ type: "text/plain; charset=utf-8", filename: "SHA256SUMS", text: `${sums}\n` })
        }
        const file = conflux.binaries.find((x) => x.name === id)
        if (!file) throw new Refusal(404, `No conflux file ${id}`)
        // A stand-in: the fixtures carry the release's digests, not its bytes.
        return new Download({ type: "application/octet-stream", filename: file.name, text: `fixture stand-in for ${file.name}\n` })
      }
    }

    // /inventory/cbom: every realm's CBOM in one, auditor and up.
    if (a === "inventory" && id === "cbom" && !b && method === "GET") {
      return new Download(fixtureAllRealmsCbom(nodes, realms.filter((r) => r.status === "active"), inventoryQuery(query)))
    }

    // /inventory/report/narrative: the AI agent's newest sections for every realm's report; publishing is an agent's.
    if (a === "inventory" && id === "report" && b === "narrative" && !nodeId) {
      if (method === "PUT") throw new Refusal(403, AGENT_PUBLISHES)
      if (method === "GET") return { narrative: narrativeOf(null) }
    }

    // /inventory/report: every active realm's readiness report in one, auditor and up.
    if (a === "inventory" && id === "report" && !b && method === "GET") return report(null, query, caller)

    // /control-events(.csv): every realm's control record in one, archived realms' included.
    if ((a === "control-events" || a === "control-events.csv") && !id && method === "GET") {
      const tagged = controlEvents
        .filter((e) => !scopedRealms || scopedRealms.includes(e.realm))
        .map((e) => ({ ...withoutRealm(e), realmId: e.realm }))
      if (a === "control-events") return fixturePage(tagged, query)
      const names = new Map(realms.map((r) => [r.id, r.name]))
      return new Download({
        type: "text/csv; charset=utf-8",
        filename: fixtureCsvName("control-events", query),
        text: fixtureCsv(
          ["at", "realm", "actor", "node_id", "action", "outcome", "details", "message", "source_addr"],
          tagged,
          query,
          (e) => [e.at, names.get(e.realmId) ?? e.realmId, e.actor, e.nodeId, e.action, e.outcome, JSON.stringify(e.details), e.message, e.sourceAddr]
        ),
      })
    }

    if (a !== "realms") throw new Refusal(404, "Not an operator route.")

    // /realms
    if (!id) {
      if (method === "GET") {
        // Filtered by role: scoped-manager sees allocated sub-realms; user sees realms containing owned nodes.
        const status = query.get("status")
        const visible =
          caller.role === "scoped-manager"
            ? realms.filter(
                (r) =>
                  r.status === "active" &&
                  r.depth > 0 &&
                  realmMembers.some((m) => m.subject === SCOPED_MANAGER_SESSION.subject && m.realmId === r.id)
              )
            : isUserOnly
              ? realms.filter((r) => r.status === "active" && nodes.some((n) => n.realmId === r.id && userOwnsNode(n)))
              : realms
        return status ? visible.filter((r) => r.status === status) : visible
      }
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
          notAfter: new Date(at + DEPLOYMENT.delegationDays * DAY).toISOString(),
          pathLen: 0,
          cidr: input.cidr,
          status: "active",
          createdBy: person,
          createdAt: new Date(at).toISOString(),
          archivedAt: null,
        }
        realms = [...realms, realm]
        return realm
      }
    }

    // /realms/:id/members
    if (id && b === "members") {
      const realm = realmOf(id)
      if (realm.depth === 0) throw new Refusal(400, "Members can only be assigned to sub-realms")
      if (!nodeId && method === "GET") return realmMembers.filter((m) => m.realmId === id)
      if (!nodeId && method === "POST") {
        if (realm.status !== "active") throw new Refusal(409, "Cannot modify members on an archived sub-realm.")
        const input = body as { subject: string; access?: "viewer" | "operator" }
        if (realmMembers.some((m) => m.realmId === id && m.subject === input.subject)) {
          throw new Refusal(409, "Account is already a member of this sub-realm.")
        }
        const acct = accounts.find((x) => x.id === input.subject)
        if (acct && acct.role === "guardian-manager") {
          acct.realmScope = "specific"
        }
        const member: ApiRealmMember = {
          id: `5f1c0a2e-0000-4000-8000-${String(Date.now()).slice(-12).padStart(12, "0")}`,
          realmId: id,
          subject: input.subject,
          username: acct?.username ?? input.subject.slice(0, 8),
          access: input.access ?? "operator",
          addedBy: me.username,
          addedAt: stamp(),
        }
        realmMembers = [...realmMembers, member]
        return new Answer(201, member)
      }
      if (nodeId === "provision" && method === "POST") {
        if (realm.status !== "active") throw new Refusal(409, "Cannot modify members on an archived sub-realm.")
        const input = body as ProvisionScopedAccountBody
        const username = input.username.trim().toLowerCase()
        if (accounts.some((x) => x.username === username)) {
          throw new Refusal(409, `An account named ${username} already exists.`)
        }
        const sub = `0b0f1c55-1a51-4d7e-9a0b-${String(Date.now()).slice(-12).padStart(12, "0")}`
        accounts.push({
          id: sub,
          username,
          firstName: input.firstName.trim(),
          lastName: input.lastName.trim(),
          email: input.email?.trim() || null,
          enabled: true,
          role: "guardian-manager",
          realmScope: "specific",
          createdAt: stamp(),
          pending: ["CONFIGURE_TOTP", "UPDATE_PASSWORD"],
          federated: false,
          protected: null,
          self: false,
          lastSignInAt: null,
          lockedOut: false,
          externalAuditor: false,
          disabledAt: null,
          disabledBy: null,
        })
        const member: ApiRealmMember = {
          id: `5f1c0a2e-0000-4000-8000-${String(Date.now() + 1).slice(-12).padStart(12, "0")}`,
          realmId: id,
          subject: sub,
          username,
          access: input.access ?? "operator",
          addedBy: me.username,
          addedAt: stamp(),
        }
        realmMembers = [...realmMembers, member]
        return new Answer(201, { member, temporaryPassword: FIXTURE_TEMPORARY_PASSWORD })
      }
      if (nodeId && !c && method === "PATCH") {
        if (realm.status !== "active") throw new Refusal(409, "Cannot modify members on an archived sub-realm.")
        const input = body as { access: "viewer" | "operator" }
        const existing = realmMembers.find((m) => m.realmId === id && m.subject === nodeId)
        if (!existing) throw new Refusal(404, "Member not found")
        const updated = { ...existing, access: input.access }
        realmMembers = realmMembers.map((m) => (m.id === existing.id ? updated : m))
        agents.followOwner(nodeId, operatedBy(nodeId))
        return updated
      }
      if (nodeId && !c && method === "DELETE") {
        const existing = realmMembers.find((m) => m.realmId === id && m.subject === nodeId)
        if (!existing) throw new Refusal(404, "Member not found")
        realmMembers = realmMembers.filter((m) => m.id !== existing.id)
        // Their agent keeps only the realms they still operate.
        agents.followOwner(nodeId, operatedBy(nodeId))
        return new Answer(204, null)
      }
      if (nodeId && c === "password" && method === "POST") {
        return { temporaryPassword: FIXTURE_TEMPORARY_PASSWORD }
      }
      if (nodeId && c === "account" && method === "PATCH") {
        const input = body as { enabled: boolean }
        const acct = accounts.find((x) => x.id === nodeId)
        if (acct) acct.enabled = input.enabled
        return { subject: nodeId, enabled: input.enabled }
      }
      if (nodeId && c === "account" && method === "DELETE") {
        const existing = realmMembers.find((m) => m.realmId === id && m.subject === nodeId)
        if (!existing) throw new Refusal(404, "Member not found")
        realmMembers = realmMembers.filter((m) => m.id !== existing.id)
        // Their agent keeps only the realms they still operate.
        agents.followOwner(nodeId, operatedBy(nodeId))
        return new Answer(204, null)
      }
      throw new Refusal(404, `No fixture for ${method} /realms/${id}/members.`)
    }

    // /realms/:id
    if (id && !b) {
      const realm = realmOf(id)
      assertUserRealm(id)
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

    // /realms/:id/control-credentials: an operator's control manifest. The API
    // issues one only in CLI mode; the fixture deployment's mode is the page's
    // to say (a test answers /guardian with control "cli"), so this one issues
    // whatever the mode, held to the API's other rules.
    if (id && b === "control-credentials" && !nodeId && method === "POST") {
      const realm = realmOf(id)
      const ask = body as { powers?: unknown; hours?: unknown }
      const powers = ask.powers
      if (
        !Array.isArray(powers) ||
        !powers.length ||
        new Set(powers).size !== powers.length ||
        powers.some((p) => !["block", "taint", "subnets", "policy", "data", "defense"].includes(p as string))
      )
        throw new Refusal(400, "each value in powers must be one of the following values: block, taint, subnets, policy, data, defense")
      const effectiveRole = caller.role === "scoped-manager" ? "manager" : fixtureRole(caller.role)
      const adminOnly = powers.filter((p) => p !== "subnets")
      if (effectiveRole !== "admin" && adminOnly.length) {
        const list =
          adminOnly.length > 1
            ? `${adminOnly.slice(0, -1).join(", ")} and ${adminOnly.at(-1)}`
            : String(adminOnly[0])
        throw new Refusal(403, `Only an admin can grant the ${list} ${adminOnly.length > 1 ? "powers" : "power"}.`)
      }
      const hours = ask.hours ?? 1
      if (typeof hours !== "number" || !Number.isInteger(hours) || hours < 1 || hours > 24)
        throw new Refusal(400, "hours must not be greater than 24")
      const issuedAt = new Date(getNow()).toISOString()
      const notAfter = new Date(getNow() + hours * 3_600_000).toISOString()
      const n = controlEvents.length
      const anchorId = `anchor${h32(`operator${n}`, 52)}`
      const taint = `guardian-cli-${hex(`operator${n}`, 32)}`
      controlEvents.unshift({
        id: `c${controlEvents.length + 1}`,
        realm: id,
        at: stamp(),
        actor: person,
        nodeId: null,
        action: "credential-issued",
        outcome: "done",
        details: { powers, hours, anchorId, notAfter },
        message: null,
        sourceAddr: "10.4.0.12",
      })
      return {
        realmId: id,
        anchorId,
        powers,
        taint,
        notAfter,
        manifest: fixtureControlManifest(realm.name, { taint, issuedAt, notAfter }, DEPLOYMENT),
      }
    }

    // /realms/:id/blocks: what the realm's admin node holds in force.
    if (id && b === "blocks" && !nodeId && method === "GET") {
      realmOf(id)
      assertUserRealm(id)
      const ownedIds = isUserOnly ? new Set(nodes.filter((n) => n.realmId === id && userOwnsNode(n)).map((n) => n.id)) : null
      return blocks
        .filter((x) => x.realm === id && (!ownedIds || (x.nodeId !== null && ownedIds.has(x.nodeId))))
        .map(withoutRealm)
    }

    // /realms/:id/quarantines: soft quarantines in force; allowTaints redacted unless admin.
    if (id && b === "quarantines" && !nodeId && method === "GET") {
      realmOf(id)
      assertUserRealm(id)
      const ownedIds = isUserOnly ? new Set(nodes.filter((n) => n.realmId === id && userOwnsNode(n)).map((n) => n.id)) : null
      const includeTaints = !scoped && (!caller.role || caller.role === "admin")
      return quarantines
        .filter((x) => x.realm === id && (!ownedIds || (x.nodeId !== null && ownedIds.has(x.nodeId))))
        .map((x) => ({
          ...withoutRealm(x),
          allowTaints: includeTaints ? x.allowTaints : [],
          allowTaintCount: x.allowTaints.length,
        }))
    }

    // /realms/:id/policies: replicated policies, active defense, and simulator (PR 3).
    if (id && b === "policies") {
      realmOf(id)
      const effectiveRole = myMemberships ? "manager" : fixtureRole(caller.role)
      const canWrite =
        !scoped && (effectiveRole === "admin" || effectiveRole === "manager")
          ? true
          : Boolean(myMemberships?.some((m) => m.realmId === id && m.access === "operator"))
      const canRedirect = !scoped && effectiveRole === "admin"
      const canReadIdp = !scoped && (effectiveRole === "admin" || effectiveRole === "auditor")
      return policiesApi.handlePolicies({
        realmId: id,
        method,
        sub: nodeId,
        action: c,
        query,
        body: (body ?? {}) as Record<string, unknown>,
        actor: { subject: callerSubject, username: person },
        canWrite,
        canRedirect,
        canReadIdp,
      })
    }

    // /realms/:id/jit-grants: offline temporary access workflow (PR 3).
    if (id && b === "jit-grants") {
      realmOf(id)
      assertUserRealm(id)
      const effectiveRole = myMemberships ? "manager" : fixtureRole(caller.role)
      const canOperate =
        !scoped && (effectiveRole === "admin" || effectiveRole === "manager")
          ? true
          : Boolean(myMemberships?.some((m) => m.realmId === id && m.access === "operator"))
      return policiesApi.handleJit({
        realmId: id,
        method,
        sub: nodeId,
        action: c,
        query,
        body: (body ?? {}) as Record<string, unknown>,
        actor: { subject: callerSubject, username: person },
        isUserOnly,
        isAuditorOnly: effectiveRole === "auditor",
        canOperate,
      })
    }

    // /realms/:id/data: storage cluster, buckets, ACLs, freezes, simulator, and audit (PR 4).
    if (id && b === "data") {
      realmOf(id)
      if (nodeId === "audit" || nodeId === "audit.csv") assertUserRealm(id)
      const effectiveRole = myMemberships ? "manager" : fixtureRole(caller.role)
      const canWrite = !isUserOnly && (
        !scoped && (effectiveRole === "admin" || effectiveRole === "manager")
          ? true
          : Boolean(myMemberships?.some((m) => m.realmId === id && m.access === "operator"))
      )
      const canDecoy = !scoped && effectiveRole === "admin"
      const ownedIds = isUserOnly ? new Set(nodes.filter((n) => userOwnsNode(n)).map((n) => n.id)) : null
      if (nodeId === "audit.csv" && method === "GET") {
        return dataAuditCsvDownload([id], query, ownedIds)
      }
      const parts = path.split("/").filter(Boolean)
      if (nodeId === "nodes" && c && parts[5] === "s3-credentials") {
        if (!canWrite) throw new Refusal(403, "Operator access required.")
        if (method === "PUT") return s3Api.saveCredentials(id, c, (body ?? {}) as Record<string, unknown>)
        if (method === "DELETE") return s3Api.clearCredentials(id, c)
      }
      if (nodeId === "s3") {
        if (!canWrite) throw new Refusal(403, "Operator access required.")
        if (c === "sessions" && !parts[5] && method === "POST") {
          return new Answer(201, s3Api.openSession(id, (body ?? {}) as Record<string, unknown>))
        }
        if (c === "sessions" && parts[5]) {
          const decodePathSegment = (raw: string): string => {
            try {
              return decodeURIComponent(raw)
            } catch {
              throw new Refusal(400, "Invalid path segment encoding.")
            }
          }
          const sessionId = decodePathSegment(parts[5])
          if (!parts[6] && method === "DELETE") return s3Api.closeSession(id, sessionId)
          if (parts[6] === "buckets" && !parts[7] && method === "GET") {
            return s3Api.listBuckets(id, sessionId)
          }
          if (parts[6] === "buckets" && !parts[7] && method === "POST") {
            // Mirrors NestJS ValidationPipe (whitelist + forbidNonWhitelisted) on CreateDataS3BucketDto
            // (@Length(1, 63) runs before @IsString() under experimentalDecorators bottom-up evaluation).
            const errs: string[] = []
            const isObj = Boolean(body && typeof body === "object")
            const record = isObj ? (body as Record<string, unknown>) : {}
            if (isObj) {
              for (const k of Object.keys(record)) {
                if (k !== "name" && !isIgnoredByValidationPipe(k)) {
                  errs.push(`property ${k} should not exist`)
                }
              }
            }
            const nameVal = record.name
            if (typeof nameVal === "string") {
              const presentationSeqs = nameVal.match(/[^\uFE0F\uFE0E][\uFE0F\uFE0E]/g) ?? []
              const surrogatePairs = nameVal.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g) ?? []
              const len = nameVal.length - presentationSeqs.length - surrogatePairs.length
              if (len < 1) errs.push("name must be longer than or equal to 1 characters")
              else if (len > 63) errs.push("name must be shorter than or equal to 63 characters")
            } else {
              const rawLen = nameVal ? (nameVal as { length?: unknown }).length : undefined
              let numLen = Number.NaN
              try {
                numLen = Number(rawLen)
              } catch {
                numLen = Number.NaN
              }
              if (!nameVal || numLen < 1) {
                errs.push("name must be longer than or equal to 1 characters")
              } else if (numLen > 63) {
                errs.push("name must be shorter than or equal to 63 characters")
              } else {
                errs.push("name must be longer than or equal to 1 and shorter than or equal to 63 characters")
              }
              errs.push("name must be a string")
            }
            if (errs.length > 0) throw new Refusal(400, errs.join("; "))
            return new Answer(201, s3Api.createBucket(id, sessionId, nameVal as string))
          }
          if (parts[6] === "buckets" && parts[7]) {
            const bucket = decodePathSegment(parts[7])
            const extractMetaHeaders = (): Record<string, string> => {
              const out: Record<string, string> = {}
              if (caller.headers) {
                for (const [k, v] of Object.entries(caller.headers)) {
                  if (k.toLowerCase().startsWith("x-amz-meta-")) out[k] = v
                }
              }
              return out
            }
            if (!parts[8] && method === "DELETE") return s3Api.deleteBucket(id, sessionId, bucket)
            if (parts[8] === "objects" && method === "GET") {
              return s3Api.listObjects(id, sessionId, bucket, query.get("prefix") ?? "", query.get("delimiter") ?? "/", {
                maxKeys: query.get("maxKeys"),
                continuationToken: query.get("continuationToken"),
              })
            }
            if (parts[8] === "object" && parts[9] === "head" && method === "GET") {
              return s3Api.headObject(id, sessionId, bucket, query.get("key") ?? "")
            }
            if (parts[8] === "object" && method === "PUT") {
              const key = query.get("key") ?? ""
              const meta = body && typeof body === "object" && !(body instanceof ArrayBuffer) ? (body as { size?: unknown; contentType?: unknown }) : null
              const sz =
                typeof meta?.size === "number" && Number.isFinite(meta.size) && meta.size >= 0
                  ? meta.size
                  : body instanceof ArrayBuffer
                    ? body.byteLength
                    : typeof body === "string"
                      ? body.length
                      : 0
              const ct = typeof meta?.contentType === "string" && meta.contentType.trim() ? meta.contentType.trim() : "application/octet-stream"
              return s3Api.putObject(id, sessionId, bucket, key, sz, ct, extractMetaHeaders())
            }
            if (parts[8] === "object" && method === "DELETE") {
              return s3Api.deleteObject(id, sessionId, bucket, query.get("key") ?? "")
            }
            if (parts[8] === "uploads" && !parts[9] && method === "POST") {
              const key = query.get("key") ?? ""
              const payload = (body ?? {}) as { contentType?: unknown }
              const ct =
                typeof payload.contentType === "string" && payload.contentType.trim()
                  ? payload.contentType.trim()
                  : "application/octet-stream"
              return new Answer(201, s3Api.createMultipartUpload(id, sessionId, bucket, key, ct, extractMetaHeaders()))
            }
            if (parts[8] === "uploads" && parts[9]) {
              const uploadId = decodePathSegment(parts[9])
              const key = query.get("key") ?? ""
              if (parts[10] === "parts" && parts[11] && !parts[12] && method === "PUT") {
                const meta =
                  body && typeof body === "object" && !(body instanceof ArrayBuffer)
                    ? (body as { size?: unknown })
                    : null
                const sz =
                  typeof meta?.size === "number" && Number.isFinite(meta.size) && meta.size >= 0
                    ? meta.size
                    : body instanceof ArrayBuffer
                      ? body.byteLength
                      : typeof body === "string"
                        ? body.length
                        : 0
                return s3Api.uploadPart(id, sessionId, bucket, key, uploadId, parts[11], sz)
              }
              if (parts[10] === "complete" && !parts[11] && method === "POST") {
                const payload = (body ?? {}) as { parts?: { partNumber: number; etag: string }[] }
                return s3Api.completeMultipartUpload(
                  id,
                  sessionId,
                  bucket,
                  key,
                  uploadId,
                  Array.isArray(payload.parts) ? payload.parts : []
                )
              }
              if (!parts[10] && method === "DELETE") {
                return s3Api.abortMultipartUpload(id, sessionId, bucket, key, uploadId)
              }
            }
          }
        }
      }
      const canReadIdp = !scoped && (effectiveRole === "admin" || effectiveRole === "auditor")
      return dataApi.handleRealmData({
        realmId: id,
        method,
        sub: nodeId,
        itemId: c,
        query,
        body: (body ?? {}) as Record<string, unknown>,
        canWrite,
        canDecoy,
        canReadIdp,
        canReadCompartments: canDecoy,
        ownedNodeIds: ownedIds,
      })
    }

    // /realms/:id/control-events: the realm's record over a period, a page at a time; `?node=` one node's alone.
    if (id && b === "control-events" && !nodeId && method === "GET") {
      realmOf(id)
      const node = query.get("node")
      const page = fixturePage(controlEvents.filter((e) => e.realm === id && (!node || e.nodeId === node)), query)
      return { items: page.items.map(withoutRealm), next: page.next }
    }
    if (id && b === "control-events.csv" && !nodeId && method === "GET") {
      const realm = realmOf(id)
      return new Download({
        type: "text/csv; charset=utf-8",
        filename: fixtureCsvName(`control-events-${slug(realm.name)}`, query),
        text: fixtureCsv(
          ["at", "actor", "node_id", "action", "outcome", "details", "message", "source_addr"],
          controlEvents.filter((e) => e.realm === id),
          query,
          (e) => [e.at, e.actor, e.nodeId, e.action, e.outcome, JSON.stringify(e.details), e.message, e.sourceAddr]
        ),
      })
    }

    // /realms/:id/renewals: the last day at a glance, as the API counts it.
    if (id && b === "renewals" && !nodeId && method === "GET") {
      realmOf(id)
      const inRealm = new Set(nodes.filter((n) => n.realmId === id).map((n) => n.id))
      const mine = renewals.filter((r) => inRealm.has(r.nodeId))
      const since = getNow() - DAY
      const hourOf = (r: { at: string }) => Math.min(23, Math.floor((new Date(r.at).getTime() - since) / HOUR))
      const day = mine.filter((r) => new Date(r.at).getTime() >= since)
      const lastRefusal = day.find((r) => r.outcome === "refused")
      return {
        hours: Array.from({ length: 24 }, (_, i) => ({
          at: new Date(since + i * HOUR).toISOString(),
          renewed: day.filter((r) => r.outcome === "renewed" && hourOf(r) === i).length,
          refused: day.filter((r) => r.outcome === "refused" && hourOf(r) === i).length,
        })),
        lastRefusal: lastRefusal ? renewalOut(lastRefusal) : null,
        // Newest first, so a node's first is its latest.
        latest: mine.filter((r, i) => mine.findIndex((x) => x.nodeId === r.nodeId) === i).map(renewalOut),
        // Every node's, none as 0, counted no further than the API's cap.
        counts: Object.fromEntries([...inRealm].map((nodeId) => [nodeId, Math.min(1000, mine.filter((r) => r.nodeId === nodeId).length)])),
      }
    }
    // /realms/:id/renewals/history(.csv): the whole record over a period, or one node's.
    if (id && b === "renewals" && (nodeId === "history" || nodeId === "history.csv") && method === "GET") {
      const realm = realmOf(id)
      const node = query.get("node")
      const inRealm = new Set(nodes.filter((n) => n.realmId === id && (!node || n.id === node)).map((n) => n.id))
      const rows = renewals.filter((r) => inRealm.has(r.nodeId)).map(renewalOut)
      if (nodeId === "history") return fixturePage(rows, query)
      const names = new Map(nodes.map((n) => [n.id, n.name]))
      return new Download({
        type: "text/csv; charset=utf-8",
        filename: fixtureCsvName(`renewals-${slug(realm.name)}`, query),
        text: fixtureCsv(
          ["at", "node_id", "node", "outcome", "reason", "source_addr", "presented_anchor_id"],
          rows,
          query,
          (r) => [r.at, r.nodeId, names.get(r.nodeId) ?? null, r.outcome, r.reason, r.sourceAddr, r.presentedAnchorId]
        ),
      })
    }

    // /realms/:id/compartments: every active node's, for an admin.
    if (id && b === "compartments" && !nodeId && method === "GET") {
      realmOf(id)
      return nodes
        .filter((n) => n.realmId === id && n.status === "active")
        .map((n): ApiRealmCompartments => ({ ...compartmentsOf(n.id), name: n.name }))
    }

    // /realms/:id/flows: the realm's largest flows, a member-to-member flow once.
    if (id && b === "flows" && !nodeId && method === "GET") {
      realmOf(id)
      const window = query.get("window") ?? "1h"
      const top = Math.min(500, Math.max(1, Number(query.get("top") ?? 100) || 100))
      const members = nodes.filter((n) => n.realmId === id && n.status === "active")
      const memberIds = new Set(members.map((n) => n.anchorId))
      if (DEPLOYMENT.metricsStore !== "ok") return { prometheus: DEPLOYMENT.metricsStore, window }
      const seen = new Set<string>()
      const flows: ApiRealmFlow[] = members.flatMap((n) =>
        (fixtureFlows(asConflux(n), window, nodes, DEPLOYMENT.metricsStore).flows ?? []).flatMap((f) => {
          // Both ends report a flow between two members; it is counted once.
          if (memberIds.has(f.peer)) {
            const pair = [n.anchorId, f.peer].sort().join("|") + `|${f.transport}|${f.port ?? ""}`
            if (seen.has(pair)) return []
            seen.add(pair)
          }
          return [
            {
              node: n.id,
              nodeName: n.name,
              peer: f.peer,
              peerName: f.peerName,
              transport: f.transport,
              source: f.source,
              destination: f.destination,
              port: f.port,
              bytes: f.outBytes + f.inBytes,
              // Every flow a fixture node reports is one it opened: its source is its own address.
              client: n.anchorId,
            },
          ]
        })
      )
      flows.sort((x, y) => y.bytes - x.bytes)
      return { prometheus: "ok", window, flows: flows.slice(0, top) }
    }

    if (id && b === "telemetry" && nodeId === "hour" && method === "GET") {
      assertUserRealm(id)
      return fixtureHour(
        nodes.filter((n) => n.realmId === id && n.status === "active" && (!isUserOnly || userOwnsNode(n))).map(asConflux),
        DEPLOYMENT.metricsStore
      )
    }

    // /realms/:id/telemetry/series: each active node's connections over the range.
    if (id && b === "telemetry" && nodeId === "series" && method === "GET") {
      realmOf(id)
      assertUserRealm(id)
      const here = nodes.filter((n) => n.realmId === id && n.status === "active" && (!isUserOnly || userOwnsNode(n))).map(asConflux)
      return fixtureSeries(here, query.get("range") ?? "1h", DEPLOYMENT.metricsStore)
    }

    if (id && b === "inventory" && method === "PUT" && ((nodeId === "plan" && c === "agent") || (nodeId === "report" && c === "narrative"))) {
      realmOf(id)
      throw new Refusal(403, AGENT_PUBLISHES)
    }

    // /realms/:id/inventory[/services/:serviceId | /machines | /plan | /cbom | /csv]: auditor and up.
    if (id && b === "inventory" && method === "GET") {
      const realm = realmOf(id)
      const q = inventoryQuery(query)
      if (!nodeId) return fixtureInventory(nodes, id, q)
      if (nodeId === "services" && c) {
        const detail = fixtureInventoryService(nodes, id, c, q)
        if (!detail) throw new Refusal(404, "Service not found")
        return detail
      }
      if (nodeId === "machines" && !c) return fixtureInventoryMachines(nodes, id, q.window, q.policy)
      if (nodeId === "plan" && !c) return fixtureInventoryPlan(nodes, id, q)
      // The AI agent's newest analysis of the plan, and its sections for the report: null where it wrote none.
      if (nodeId === "plan" && c === "agent")
        return {
          plan: fixtureAgentPlan(
            id,
            () => fixtureInventoryPlan(nodes, id, PLAN_QUERY).steps,
            () => fixtureInventory(nodes, id, CHANGES_QUERY)
          ),
        }
      if (nodeId === "report" && c === "narrative") return { narrative: narrativeOf(id) }
      if (nodeId === "cbom" && !c) return new Download(fixtureInventoryCbom(nodes, realm, q))
      if (nodeId === "csv" && !c) return new Download(fixtureInventoryCsv(nodes, realm, q))
      if (nodeId === "report" && !c) return report(id, query, caller)
    }

    // /realms/:id/telemetry
    if (id && b === "telemetry" && method === "GET") {
      assertUserRealm(id)
      // In-band figures stand on their own: the store being down or absent
      // changes what the OTLP side says, not whether the route answers.
      const here = nodes.filter((n) => n.realmId === id && n.status === "active" && (!isUserOnly || userOwnsNode(n)))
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
      assertUserRealm(id)
      if (method === "GET") {
        const owner = isUserOnly ? me.id : query.get("owner")
        return nodes.filter((n) => n.realmId === id && (!owner || n.owner.subject === owner))
      }
      if (method === "POST") {
        const input = body as CommissionBody
        const at = getNow()
        const genesis = realm.depth === 0
        const gateway = !genesis && input.gateway === true
        const exit = gateway && input.exit === true
        // As the API refuses an observer: it runs no anchor, so it seeds no tree,
        // takes no gateway or address, and is there to record flows.
        const observer = input.observer === true
        if (observer && genesis)
          throw new Refusal(400, "A genesis node seeds the tree and runs an anchor; an observer is commissioned in a sub-realm.")
        if (observer && (input.gateway || input.exit || input.address))
          throw new Refusal(400, "An observer runs no anchor: it takes no gateway, exit or overlay IPv4 address.")
        if (observer && input.flows === false) throw new Refusal(400, "An observer records flows: they cannot be turned off for one.")
        const dataNode = input.dataNode === true
        const defense = input.defense === true
        const dataZone = input.dataZone?.trim() || undefined
        const dataS3Endpoint = input.dataS3Endpoint?.trim() || undefined
        if (dataNode && observer)
          throw new Refusal(400, "An observer runs no anchor and cannot be commissioned as a dataNode.")
        if (defense && observer)
          throw new Refusal(400, "An observer runs no anchor and cannot be commissioned as a defence node.")
        if (!dataNode && (dataZone || dataS3Endpoint))
          throw new Refusal(400, "dataZone and dataS3Endpoint require dataNode: true.")
        if (dataZone) {
          if (/[\x00-\x1f\x7f]/.test(dataZone) || new TextEncoder().encode(dataZone).length > 64) {
            throw new Refusal(400, "dataZone must be at most 64 UTF-8 bytes without control characters.")
          }
        }
        if (dataS3Endpoint) {
          const epErr = s3EndpointError(dataS3Endpoint)
          if (epErr) throw new Refusal(400, epErr)
        }
        let address: string | null = null
        if (!genesis && !gateway && !observer) {
          // As the API allocates: with no address asked for, the lowest one in the
          // range no active node holds.
          const free = lowestFree(
            realm.cidr,
            nodes.filter((n) => n.realmId === id && n.status === "active" && n.address).map((n) => n.address!)
          )
          if (!input.address && !free) throw new Refusal(409, `Realm range ${realm.cidr} is full: every address is assigned to an active node.`)
          address = input.address ?? free!
        }
        const made = {
          ...makeNode(id, input.name, address, {
            pub: input.publicAddr ?? null,
            taints: input.taints ?? [],
            na: new Date(at + DEPLOYMENT.nodeCredentialDays * DAY).toISOString(),
            lr: null,
            ia: new Date(at).toISOString(),
            by: person,
            ex: true,
            desc: input.description ?? "",
            gw: gateway,
            exit,
            obs: observer,
            dataNode,
            defense,
            dataZone,
            dataS3Endpoint,
            fb: genesis ? (input.fallback ?? DEFAULT_GENESIS_FALLBACK) : undefined,
          }),
          flows: input.flows !== false,
          id: `n-${id}-${input.name}-${nodes.length}`,
        }
        const node = toApiNode({ ...made, owner: { subject: callerSubject, username: person } }, realms)
        nodes = [...nodes, node]
        commissioned[node.id] = input.taints ?? []
        return { node, manifest: fixtureManifest(made, DEPLOYMENT, realm.cidr), renewalUrl: `${DEPLOYMENT.apiUrl}/nodes/${node.id}/credential` }
      }
    }

    // /realms/:id/nodes/:nodeId[/…]
    if (id && b === "nodes" && nodeId) {
      const node = nodeOf(nodeId)
      if (node.realmId !== id) throw new Refusal(404, "Node not found")
      assertUserNode(node)
      if (!c && method === "GET") return node
      if (!c && method === "DELETE") {
        const revoked = { ...node, status: "revoked", revokedAt: stamp(), revokedBy: person }
        nodes = nodes.map((n) => (n.id === nodeId ? revoked : n))
        return revoked
      }
      if (c === "permanent" && method === "DELETE") {
        if (node.status !== "revoked") throw new Refusal(409, "Node is active; revoke it before deleting.")
        keepsOwner(node, null, true)
        controlEvents.unshift({
          id: `c${controlEvents.length + 1}`,
          realm: id,
          at: stamp(),
          actor: person,
          nodeId: null,
          action: "node-deleted",
          outcome: "done",
          details: { name: node.name, anchorId: node.anchorId, role: node.role, revokedAt: node.revokedAt, revokedBy: node.revokedBy },
          message: null,
          sourceAddr: "10.4.0.12",
        })
        nodes = nodes.filter((n) => n.id !== nodeId)
        return null
      }
      if (c === "manifest" && method === "GET") {
        if (node.status !== "active") {
          throw new Refusal(409, "Cannot download manifest for a revoked node.")
        }
        return { manifest: fixtureManifest(asConflux(node), DEPLOYMENT, realmOf(id).cidr) }
      }
      const record = (action: ApiControlEvent["action"], details: Record<string, unknown>) =>
        controlEvents.unshift({
          id: `c${controlEvents.length + 1}`,
          realm: id,
          at: stamp(),
          actor: person,
          nodeId: node.id,
          action,
          outcome: "done",
          details,
          message: null,
          sourceAddr: "10.4.0.12",
        })
      // Held to the API's rules: an enabled person for owner, active genesis
      // node for fallback, and no-op writes record nothing.
      if (!c && method === "PATCH") {
        const patch = body as { owner?: unknown; fallback?: NodeFallback; dataZone?: unknown; dataS3Endpoint?: unknown; dataMaxSize?: unknown }
        if (
          patch.owner === undefined &&
          patch.fallback === undefined &&
          patch.dataZone === undefined &&
          patch.dataS3Endpoint === undefined &&
          patch.dataMaxSize === undefined
        ) {
          throw new Refusal(400, "At least one field must be provided.")
        }
        let next = node
        if (patch.owner !== undefined) {
          if (typeof patch.owner !== "string" || !patch.owner.trim()) throw new Refusal(400, "owner must be a string")
          const account = accounts.find((x) => x.id === (patch.owner as string).trim())
          if (!account) throw new Refusal(404, "Account not found.")
          // A manager hands a node only to a user they answer for, or keeps it (the API's `assertMayHandTo`).
          if (reach && account.id !== callerSubject && !reach.people.includes(account))
            throw new Refusal(403, "A manager hands a node only to a user who owns a node in a realm they operate, or keeps it.")
          if (!account.enabled) throw new Refusal(409, `${account.username} is disabled. Enable the account first, or choose another.`)
          if (node.status === "revoked") throw new Refusal(409, "Node is revoked; its owner remains as recorded at revocation.")
          if (node.owner.subject !== account.id) {
            keepsOwner(node, account.id)
            next = { ...next, owner: { subject: account.id, username: account.username } }
            record("owner-changed", { from: node.owner, to: next.owner })
          }
        }
        if (patch.fallback !== undefined) {
          if (node.role !== "genesis") throw new Refusal(400, "Only genesis nodes host a stream-fallback listener.")
          if (node.status === "revoked") throw new Refusal(409, "Node is revoked; its stream-fallback settings cannot be changed.")
          const fb = patch.fallback
          const problem = strictFallbackProblem(fb)
          if (problem) throw new Refusal(400, problem)
          if (JSON.stringify(node.fallback) !== JSON.stringify(fb)) {
            next = { ...next, fallback: fb }
            record("fallback-changed", { from: node.fallback, to: fb })
          }
        }
        if (patch.dataZone !== undefined || patch.dataS3Endpoint !== undefined || patch.dataMaxSize !== undefined) {
          if (node.status === "revoked") throw new Refusal(409, "Node is revoked; its storage settings cannot be changed.")
          if (!node.dataNode) throw new Refusal(409, "Storage settings require a node commissioned with dataNode: true.")
          const nextZone =
            patch.dataZone === undefined
              ? node.dataZone
              : patch.dataZone === null || String(patch.dataZone).trim() === ""
                ? null
                : String(patch.dataZone).trim()
          const nextEndpoint =
            patch.dataS3Endpoint === undefined
              ? node.dataS3Endpoint
              : patch.dataS3Endpoint === null || String(patch.dataS3Endpoint).trim() === ""
                ? null
                : String(patch.dataS3Endpoint).trim()
          const nextMaxSize =
            patch.dataMaxSize === undefined
              ? node.dataMaxSize ?? null
              : patch.dataMaxSize === null || String(patch.dataMaxSize).trim() === ""
                ? null
                : String(patch.dataMaxSize).trim()
          if (nextZone && (/[\x00-\x1f\x7f]/.test(nextZone) || Buffer.byteLength(nextZone, "utf8") > 64)) {
            throw new Refusal(400, "dataZone must be up to 64 bytes with no control characters.")
          }
          if (nextEndpoint) {
            const epErr = s3EndpointError(nextEndpoint)
            if (epErr) throw new Refusal(400, epErr)
          }
          if (nextMaxSize) {
            const UINT64_MAX = BigInt("18446744073709551615")
            const BYTE_SIZE_MULTIPLIERS: Record<string, bigint> = {
              "": BigInt(1),
              b: BigInt(1),
              kb: BigInt("1000"),
              mb: BigInt("1000000"),
              gb: BigInt("1000000000"),
              tb: BigInt("1000000000000"),
              pb: BigInt("1000000000000000"),
              kib: BigInt(1024),
              mib: BigInt(1048576),
              gib: BigInt(1073741824),
              tib: BigInt("1099511627776"),
              pib: BigInt("1125899906842624"),
            }
            const m = nextMaxSize.length <= 32 ? /^(\d+)\s*([a-zA-Z]*)$/.exec(nextMaxSize) : null
            if (!m) {
              throw new Refusal(
                400,
                "dataMaxSize must be a positive integer with optional unit (B, KB, MB, GB, TB, PB, KiB, MiB, GiB, TiB, or PiB)."
              )
            }
            const num = BigInt(m[1])
            const unit = m[2].toLowerCase()
            if (!Object.hasOwn(BYTE_SIZE_MULTIPLIERS, unit)) {
              throw new Refusal(
                400,
                `Unknown byte size unit "${m[2]}" (want B, KB, MB, GB, TB, PB, KiB, MiB, GiB, TiB, or PiB).`
              )
            }
            const total = num * BYTE_SIZE_MULTIPLIERS[unit]
            if (total === BigInt(0)) throw new Refusal(400, "dataMaxSize must be greater than zero.")
            if (num > UINT64_MAX || total > UINT64_MAX) throw new Refusal(400, "dataMaxSize overflows uint64.")
          }
          if (nextZone !== node.dataZone || nextEndpoint !== node.dataS3Endpoint || nextMaxSize !== (node.dataMaxSize ?? null)) {
            const from: Record<string, string | null> = {}
            const to: Record<string, string | null> = {}
            if (nextZone !== node.dataZone) {
              from.dataZone = node.dataZone ?? null
              to.dataZone = nextZone ?? null
            }
            if (nextEndpoint !== node.dataS3Endpoint) {
              from.dataS3Endpoint = node.dataS3Endpoint ?? null
              to.dataS3Endpoint = nextEndpoint ?? null
            }
            if (nextMaxSize !== (node.dataMaxSize ?? null)) {
              from.dataMaxSize = node.dataMaxSize ?? null
              to.dataMaxSize = nextMaxSize ?? null
            }
            next = { ...next, dataZone: nextZone, dataS3Endpoint: nextEndpoint, dataMaxSize: nextMaxSize }
            record("storage-changed", { from, to })
          }
        }
        if (next !== node) nodes = nodes.map((n) => (n.id === nodeId ? next : n))
        return next
      }
      // A user made together with the node they own: how a manager makes one (the API's `ownerAccount`).
      if (c === "owner-account" && method === "POST") {
        // A revoked node keeps its last owner as a record: it is never handed on.
        if (node.status !== "active")
          throw new Refusal(409, `${node.name} is revoked, so it is not handed to anyone: make the user with a running node.`)
        // Its present owner kept among the manager's people, before anyone is made.
        keepsOwner(node, null)
        const made = accountsRoute("POST", undefined, undefined, query, { ...(body as object), role: "guardian-user" }, null) as {
          account: ApiAccount
          temporaryPassword: string
        }
        const next = { ...node, owner: { subject: made.account.id, username: made.account.username } }
        record("owner-changed", { from: node.owner, to: next.owner })
        nodes = nodes.map((n) => (n.id === nodeId ? next : n))
        return new Answer(201, { ...made, node: next })
      }
      // Moving and serving are for a machine in service: a revoked one is blocked.
      const inService = (what: string) => {
        if (node.status === "revoked") throw new Refusal(409, `${node.name} is revoked and cannot be ${what}. Block it to cut off its overlay access now.`)
      }
      if (c === "taints" && method === "GET") return compartmentsOf(node.id)
      if (c === "taints" && method === "PUT") {
        inService("moved")
        const taints = (body as { taints?: unknown }).taints
        if (!Array.isArray(taints) || taints.some((t) => typeof t !== "string"))
          throw new Refusal(400, "taints must be an array of strings")
        const problem = taintsProblem(taints as string[])
        if (problem) throw new Refusal(400, problem)
        const gen = String(Number(moves[node.id]?.gen ?? 0) + 1)
        moves[node.id] = { taints: taints as string[], gen, at: stamp(), by: person }
        record("taints-moved", { count: taints.length, gen })
        return compartmentsOf(node.id)
      }
      if (c === "subnets" && method === "GET") {
        inService("queried for its served networks")
        return servedBy(node.id)
      }
      if (c === "subnets" && method === "PUT") {
        inService("assigned networks to serve")
        const entries = (body as { subnets?: unknown }).subnets
        if (!Array.isArray(entries) || entries.some((e) => typeof e !== "string" || !e || e.length > 256))
          throw new Refusal(400, "each value in subnets must be a string of 1 to 256 characters")
        if (entries.length > 64) throw new Refusal(400, "subnets must contain no more than 64 elements")
        if (new Set(entries).size !== entries.length) throw new Refusal(400, "All subnets's elements must be unique")
        const { offered, withheld } = serve(node.name, entries as string[], lans[node.id] ?? null, moves[node.id]?.taints ?? commissioned[node.id] ?? [])
        served[node.id] = { entries: entries as string[], source: "console", by: adminNodeOf(id), at: stamp(), withheld, offered }
        record("subnets-set", { subnets: entries, offered, withheld })
        return servedBy(node.id)
      }
      if (c === "block") {
        // Held to the API's rules: a reason, at most 256 bytes as anchor carries
        // it, and an unblock of something not blocked is refused.
        const reached = Math.max(0, nodes.filter((n) => n.realmId === id && n.status === "active" && n.id !== node.id).length)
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
      if (c === "quarantine") {
        const reached = Math.max(0, nodes.filter((n) => n.realmId === id && n.status === "active" && n.id !== node.id).length)
        if (method === "POST") {
          const input = (body ?? {}) as {
            reason?: unknown
            allowPeers?: unknown
            allowPrefixes?: unknown
            allowTaints?: unknown
            notAfter?: string | null
          }
          if (typeof input.reason !== "string" || !input.reason.trim())
            throw new Refusal(400, "reason must not be blank")
          const reason = input.reason
          if (new TextEncoder().encode(reason).length > 256) throw new Refusal(400, "reason must be at most 256 bytes of UTF-8")
          const asStrings = (val: unknown, label: string): string[] => {
            if (val === undefined) return []
            if (!Array.isArray(val) || val.some((x) => typeof x !== "string"))
              throw new Refusal(400, `${label} must be an array of strings`)
            if (val.length > 64) throw new Refusal(400, `${label} must contain no more than 64 elements`)
            if (new Set(val).size !== val.length) throw new Refusal(400, `All ${label}'s elements must be unique`)
            return val as string[]
          }
          const allowPeers = asStrings(input.allowPeers, "allowPeers")
          if (allowPeers.some((p) => !ANCHOR_ID.test(p))) throw new Refusal(400, "allowPeers entries must be valid anchor IDs")
          const allowPrefixes = asStrings(input.allowPrefixes, "allowPrefixes")
          if (allowPrefixes.some((p) => !isValidCidr(p)))
            throw new Refusal(400, "allowPrefixes entries must be valid IPv4 or IPv6 CIDR prefixes")
          const allowTaints = asStrings(input.allowTaints, "allowTaints")
          if (allowTaints.some((t) => !TAINT.test(t)))
            throw new Refusal(400, "each value in allowTaints must be a valid compartment label")
          const until = input.notAfter ?? null
          if (until !== null) {
            if (typeof until !== "string") throw new Refusal(400, "notAfter must be a valid ISO 8601 date string")
            const ms = Date.parse(until)
            if (!Number.isFinite(ms)) throw new Refusal(400, "notAfter must be a valid ISO 8601 date string")
            if (ms <= getNow()) throw new Refusal(400, "notAfter is in the past")
            if (ms > MAX_WIRE_TIME_MS)
              throw new Refusal(
                400,
                "notAfter is later than the latest end a quarantine supports; leave it empty for a quarantine that lasts until it is lifted"
              )
          }
          quarantines = [
            ...quarantines.filter((x) => x.anchorId !== node.anchorId),
            {
              realm: id,
              anchorId: node.anchorId,
              nodeId: node.id,
              nodeName: node.name,
              issuer: adminNodeOf(id),
              since: stamp(),
              until,
              reason,
              allowPeers,
              allowPrefixes,
              allowTaints,
              allowTaintCount: allowTaints.length,
            },
          ]
          record("quarantined", {
            reason,
            notAfter: until,
            allowPeerCount: allowPeers.length,
            allowPrefixCount: allowPrefixes.length,
            allowTaintCount: allowTaints.length,
            reached,
          })
          return {
            nodeId: node.id,
            anchorId: node.anchorId,
            reason,
            until,
            allowPeers,
            allowPrefixes,
            allowTaintCount: allowTaints.length,
            reached,
          }
        }
        if (method === "DELETE") {
          if (!quarantines.some((x) => x.anchorId === node.anchorId))
            throw new Refusal(409, `anchor: the quarantine was refused: ${node.name} is not quarantined`)
          quarantines = quarantines.filter((x) => x.anchorId !== node.anchorId)
          record("unquarantined", { reached })
          return { nodeId: node.id, reached }
        }
      }
      if (c === "kill-flows" && method === "POST") {
        if (node.status === "revoked")
          throw new Refusal(409, `${node.name} is revoked and cannot be sent a kill-flows order. Block it to cut off its overlay access now.`)
        const input = (body ?? {}) as { peer?: unknown; proto?: unknown; dstPort?: unknown; grantId?: unknown }
        const peer = input.peer === undefined || input.peer === null || input.peer === "" ? null : input.peer
        if (peer !== null && (typeof peer !== "string" || !ANCHOR_ID.test(peer)))
          throw new Refusal(400, "peer must be a valid anchor ID")
        const proto = input.proto === undefined ? 0 : input.proto
        if (typeof proto !== "number" || !Number.isInteger(proto) || proto < 0 || proto > 255)
          throw new Refusal(400, "proto must be an integer between 0 and 255")
        const dstPort = input.dstPort === undefined ? 0 : input.dstPort
        if (typeof dstPort !== "number" || !Number.isInteger(dstPort) || dstPort < 0 || dstPort > 65535)
          throw new Refusal(400, "dstPort must be an integer between 0 and 65535")
        const grantId = input.grantId === undefined || input.grantId === null || input.grantId === "" ? null : input.grantId
        if (
          grantId !== null &&
          (typeof grantId !== "string" ||
            !GRANT_ID_PRINTABLE.test(grantId) ||
            new TextEncoder().encode(grantId).length > 64)
        )
          throw new Refusal(400, "grantId must be printable ASCII of at most 64 bytes")
        const flowsKilled = 3
        const rstsSent = 6
        record("flows-killed", { peer, proto, dstPort, grantId, flowsKilled, rstsSent })
        return { nodeId: node.id, anchorId: node.anchorId, flowsKilled, rstsSent }
      }
      if (c === "rekey" && method === "POST") {
        if (node.status === "revoked")
          throw new Refusal(409, `${node.name} is revoked and cannot be rekeyed. Block it to cut off its overlay access now.`)
        const input = (body ?? {}) as { peer?: unknown }
        const peer = input.peer === undefined || input.peer === null || input.peer === "" ? null : input.peer
        if (peer !== null && (typeof peer !== "string" || !ANCHOR_ID.test(peer)))
          throw new Refusal(400, "peer must be a valid anchor ID")
        const sessionsRotated = peer ? 1 : Math.max(1, nodes.filter((n) => n.realmId === id && n.status === "active" && n.id !== node.id).length)
        const certRotated = !peer
        record("rekeyed", { peer, sessionsRotated, certRotated })
        return { nodeId: node.id, anchorId: node.anchorId, sessionsRotated, certRotated }
      }
      if (c === "snapshot" && method === "POST") {
        if (node.status === "revoked")
          throw new Refusal(409, `${node.name} is revoked and cannot be queried for a forensic snapshot. Block it to cut off its overlay access now.`)
        const input = (body ?? {}) as { includeCbom?: unknown; maxEntries?: unknown }
        if (input.includeCbom !== undefined && typeof input.includeCbom !== "boolean")
          throw new Refusal(400, "includeCbom must be a boolean")
        const includeCbom = input.includeCbom ?? false
        const maxEntries = input.maxEntries === undefined ? 0 : input.maxEntries
        if (typeof maxEntries !== "number" || !Number.isInteger(maxEntries) || maxEntries < 0 || maxEntries > 65535)
          throw new Refusal(400, "maxEntries must be an integer between 0 and 65535")
        const entries = [
          {
            source: "ebpf",
            role: "client",
            ipProtocol: 6,
            service: "https",
            port: 443,
            protocol: "tls",
            application: "curl",
            keyExchange: "X25519MLKEM768",
            group: "pqc",
            standing: "ok",
            tlsVersion: "1.3",
            cipherSuite: "TLS_AES_256_GCM_SHA384",
            process: "conflux",
            unit: "conflux.service",
            user: "conflux",
            flows: 7,
            firstSeen: stamp(),
            lastSeen: stamp(),
          },
        ]
        const limited = maxEntries > 0 ? entries.slice(0, maxEntries) : entries
        const cbom = includeCbom
          ? JSON.stringify(
              {
                bomFormat: "CycloneDX",
                specVersion: "1.6",
                metadata: { component: { name: node.name, type: "application" } },
                components: [{ type: "cryptographic-asset", name: "X25519MLKEM768" }],
              },
              null,
              2
            )
          : null
        record("snapshot-collected", {
          includeCbom,
          maxEntries,
          observerRunning: true,
          truncated: maxEntries > 0 && entries.length > maxEntries,
          activeFlows: entries.length,
          activeSessions: 2,
          entryCount: limited.length,
          cbomBytes: cbom ? new TextEncoder().encode(cbom).length : 0,
        })
        return {
          nodeId: node.id,
          anchorId: node.anchorId,
          observerRunning: true,
          truncated: maxEntries > 0 && entries.length > maxEntries,
          activeFlows: entries.length,
          activeSessions: 2,
          entries: limited,
          cbom,
        }
      }
      if (c === "in-band" && method === "GET") return fixtureInBand(asConflux(node))
      if (c === "metrics" && method === "GET") {
        return fixtureHistory(asConflux(node), query.get("range") ?? "1h", DEPLOYMENT.metricsStore)
      }
      if (c === "flows" && method === "GET") {
        return fixtureFlows(asConflux(node), query.get("window") ?? "1h", nodes, DEPLOYMENT.metricsStore)
      }
    }

    throw new Refusal(404, `No fixture for ${method} ${path}.`)
  }

  /**
   * `/accounts`, held to the API's rules: the admin's own account, protected ones, the last admin, brokered.
   * A manager's (`manager`) reaches only the users they answer for, as the API's `AccountsController`
   * draws it: those who own a node in a realm they operate.
   */
  function accountsRoute(
    method: string,
    id: string | undefined,
    b: string | undefined,
    query: URLSearchParams,
    body: unknown,
    manager: { person: string; people: ApiAccount[] } | null
  ): unknown {
    const brokered = DEPLOYMENT.identityMode === "brokered"
    const record = (action: ApiAccountEvent["action"], target: string, details: ApiAccountEvent["details"] = {}) =>
      accountEvents.unshift({ id: `e${accountEvents.length + 1}`, at: stamp(), actor: me.username, action, target, outcome: "done", details, sourceAddr: "10.4.0.12" })
    const standaloneOnly = () => {
      if (brokered)
        throw new Refusal(409, "Accounts cannot be changed here. In brokered mode the agency identity provider manages accounts, and its groups assign roles at each sign-in. Make the change there.")
    }
    const target = (accountId: string) => {
      const acct = accounts.find((x) => x.id === accountId)
      if (!acct || (manager && !manager.people.includes(acct))) throw new Refusal(404, "Account not found.")
      if (acct.self)
        throw new Refusal(409, "You cannot change your own account. Another admin must make the change, so that no one can lock themselves out or grant themselves a role.")
      if (acct.protected) throw new Refusal(409, `${acct.username} ${acct.protected}, so guardian does not manage it. Change it in Keycloak.`)
      return acct
    }
    const keepAnAdmin = (acct: ApiAccount) => {
      if (acct.role === "guardian-admin" && acct.enabled && !accounts.some((x) => x !== acct && x.enabled && x.role === "guardian-admin"))
        throw new Refusal(409, "This would leave no enabled admin. Make another account an admin first.")
    }

    if (!id) {
      if (method === "GET") return { mode: DEPLOYMENT.identityMode, accounts: manager ? manager.people : accounts }
      if (method === "POST") {
        if (manager)
          throw new Refusal(
            403,
            "A manager makes a user together with the node they own: POST /realms/{realmId}/nodes/{id}/owner-account."
          )
        standaloneOnly()
        const req = body as CreateAccountBody
        if (!SLUG_ID.test(req.username)) throw new Refusal(400, 'username must be 2 to 63 lowercase letters, digits, ".", "_" or "-", starting with a letter or digit')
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
          lastSignInAt: null,
          lockedOut: false,
          externalAuditor: false,
          disabledAt: null,
          disabledBy: null,
        }
        accounts.push(account)
        record("created", account.username, { role: account.role })
        return { account, temporaryPassword: FIXTURE_TEMPORARY_PASSWORD }
      }
    }

    if (id === "owners" && !b && method === "GET") {
      // A manager hands a node to a user they answer for, or keeps it.
      return accounts
        .filter((x) => x.enabled && !x.externalAuditor)
        .filter((x) => !manager || x.username === manager.person || manager.people.includes(x))
        .map(
          (x): ApiOwnerEntry => ({
            id: x.id,
            username: x.username,
            firstName: x.firstName,
            lastName: x.lastName,
            enabled: x.enabled,
          })
        )
        .sort((a, b) => a.username.localeCompare(b.username))
    }

    // A manager's: what they did, and what befell the people they answer for.
    const recorded = manager
      ? accountEvents.filter((e) => e.actor === manager.person || manager.people.some((x) => x.username === e.target))
      : accountEvents
    if (id === "events" && method === "GET") return fixturePage(recorded, query)
    if (id === "events.csv" && method === "GET") {
      return new Download({
        type: "text/csv; charset=utf-8",
        filename: fixtureCsvName("account-events", query),
        text: fixtureCsv(
          ["at", "actor", "action", "target", "outcome", "details", "source_addr"],
          recorded,
          query,
          (e) => [e.at, e.actor, e.action, e.target, e.outcome, JSON.stringify(e.details), e.sourceAddr]
        ),
      })
    }

    if (id && !b) {
      const change = body as { role?: ApiAccount["role"]; realmScope?: AccountRealmScope; enabled?: boolean }
      if (method === "PATCH" && manager && (change.role !== undefined || change.realmScope !== undefined))
        throw new Refusal(403, "A manager may enable or disable a user, never give a role or a realm scope.")
      const acct = target(id)
      if (method === "PATCH") {
        if (change.role !== undefined && change.role !== acct.role) {
          standaloneOnly()
          if (change.role !== "guardian-admin") keepAnAdmin(acct)
          record("role-changed", acct.username, { from: acct.role, to: change.role })
          acct.role = change.role
          if (change.role !== "guardian-manager") {
            acct.realmScope = null
          }
        }
        if (change.realmScope !== undefined) {
          if (acct.role !== "guardian-manager") {
            throw new Refusal(400, "realmScope applies only to guardian-manager accounts.")
          }
          acct.realmScope = change.realmScope
        }
        if (change.enabled !== undefined && change.enabled !== acct.enabled) {
          if (brokered && !acct.federated) throw new Refusal(409, `${acct.username} is a local account in a brokered deployment (typically the break-glass account) and can only be changed in Keycloak.`)
          if (!change.enabled) keepAnAdmin(acct)
          acct.enabled = change.enabled
          record(change.enabled ? "enabled" : "disabled", acct.username)
          // As the API reads them back from the record just written: this operator, now; nobody once enabled.
          acct.disabledAt = change.enabled ? null : accountEvents[0].at
          acct.disabledBy = change.enabled ? null : me.username
        }
        return acct
      }
      if (method === "DELETE") {
        standaloneOnly()
        keepAnAdmin(acct)
        // As the API refuses it: an account deleted from under its running machines would leave them answering to nobody.
        const owned = nodes.filter((n) => n.status === "active" && n.owner.subject === acct.id).length
        if (owned)
          throw new Refusal(
            409,
            `${acct.username} still owns ${owned === 1 ? "an active node" : `${owned} active nodes`}. Transfer ownership first (Nodes, Owner), then delete the account.`
          )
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
    if (id && b === "unlock" && method === "POST") {
      const acct = target(id)
      acct.lockedOut = false
      record("unlocked", acct.username)
      return acct
    }

    throw new Refusal(404, `No fixture for ${method} /accounts.`)
  }

  return (method, path, query, body, caller) => {
    try {
      const answer = route(method, path, query, body, caller)
      if (answer instanceof Download) {
        const { type, filename, text } = answer.file
        return { status: 200, body: text, headers: { "Content-Type": type, "Content-Disposition": `attachment; filename="${filename}"` } }
      }
      return answer instanceof Answer ? { status: answer.status, body: answer.body } : { status: 200, body: answer }
    } catch (e) {
      // Nest answers an exception given an object with that object, and one given a message with its status beside it.
      if (e instanceof Refusal)
        return {
          status: e.status,
          body: e.body ? { ...e.body, message: e.message } : { statusCode: e.status, message: e.message },
        }
      throw e
    }
  }
}

const g = globalThis as unknown as { __guardianFixtures?: Map<string, FixtureBackend> }
const backends = (g.__guardianFixtures ??= new Map())

/** The fixture backend for one browser session, made on first use. The oldest go first past 200. */
export function fixtureBackendFor(sessionId: string, start: FixtureStart = {}): FixtureBackend {
  let backend = backends.get(sessionId)
  if (!backend) {
    if (backends.size >= 200) backends.delete(backends.keys().next().value!)
    backend = createFixtureBackend(start)
    backends.set(sessionId, backend)
  }
  return backend
}
