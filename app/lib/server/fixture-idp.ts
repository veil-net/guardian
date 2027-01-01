import type { ApiNode } from "@/lib/guardian/api-types"
import { FIXTURE_NOW } from "@/lib/guardian/format"
import type {
  CreateIdpConnectorInput,
  CreateIdpPolicyMappingInput,
  CreateSiemForwarderInput,
  IdpCompilePreview,
  IdpConnectorView,
  IdpIdentityLinkView,
  IdpMappingTargetKind,
  IdpPolicyMappingView,
  IdpPolicyProvenance,
  IdpRealmSettingsView,
  SiemForwarderView,
  UpdateIdpConnectorInput,
  UpdateIdpRealmSettingsInput,
  UpsertIdpIdentityLinkInput,
} from "@/lib/guardian/idp"
import { isValidCidr } from "@/lib/guardian/control"
import { validateBucketName, validateKeyPrefix } from "@/lib/guardian/data"
import { isValidHttpsUrlClient } from "@/lib/guardian/idp"
import { idpMappingPrefixFromRuleId } from "@/lib/guardian/residency"

export type IdpProvenanceResolver = (
  realmId: string,
  targetKind: IdpMappingTargetKind,
  targetKey: string,
  sourceIdpRuleId: string | null,
  spec: unknown,
) => IdpPolicyProvenance[]

export interface FixtureIdpDeps {
  refusal: (status: number, message: string) => Error
  nodes: () => ApiNode[]
  realms: () => Array<{ id: string; name: string }>
  recordEvent: (
    realmId: string,
    nodeId: string | null,
    action: "idp-synced" | "idp-policy-compiled" | "siem-exported",
    details: Record<string, unknown>,
  ) => void
  onCompileMapping?: (mapping: IdpPolicyMappingView, matchedAnchorIds: string[]) => void
  onDeleteMapping?: (mapping: IdpPolicyMappingView) => void
}

export type FixtureMappingRulePlan<R> =
  | { action: "noop" }
  | { action: "delete" }
  | { action: "update"; rules: R[] }

function isAllIdpOwned(
  sourceIdpRuleId: string | null,
  mappingId: string,
  origRules: readonly { id?: unknown }[],
): boolean {
  return (
    sourceIdpRuleId === mappingId ||
    (origRules.length > 0 &&
      origRules.every((r) => typeof r.id === "string" && r.id.startsWith("idp-")))
  )
}

/**
 * Shared fixture planner matching api/src/idp/idp.service.ts
 * planMappingRuleMerge / planMappingRuleRemoval (+ Batch 1A-2 guards).
 */
export function planFixtureMappingRules<R extends { id?: unknown }>(input: {
  mode: "merge" | "remove"
  origRules: readonly R[]
  compiledRules?: readonly R[]
  rulePrefix: string
  defaultDeny: boolean
  sourceIdpRuleId: string | null
  mappingId: string
  policyLabel: string
  refusal: (status: number, message: string) => Error
}): FixtureMappingRulePlan<R> {
  const retained = input.origRules.filter(
    (r) => typeof r.id !== "string" || !r.id.startsWith(input.rulePrefix),
  )
  const compiled = input.compiledRules ?? []
  if (input.mode === "remove") {
    if (retained.length === input.origRules.length) {
      return { action: "noop" }
    }
    if (retained.length === 0 && input.defaultDeny) {
      if (!isAllIdpOwned(input.sourceIdpRuleId, input.mappingId, input.origRules)) {
        throw input.refusal(
          409,
          `Cannot delete mapping: target default-deny ${input.policyLabel} would be left empty.`,
        )
      }
      return { action: "delete" }
    }
    if (retained.length === 0 && input.sourceIdpRuleId === input.mappingId) {
      return { action: "delete" }
    }
    return { action: "update", rules: retained }
  }

  if (retained.length === input.origRules.length && compiled.length === 0) {
    return { action: "noop" }
  }
  const merged = [...retained, ...compiled]
  if (merged.length === 0 && input.defaultDeny) {
    if (!isAllIdpOwned(input.sourceIdpRuleId, input.mappingId, input.origRules)) {
      throw input.refusal(
        409,
        `Cannot compile mapping: target default-deny ${input.policyLabel} would be left empty.`,
      )
    }
    return { action: "delete" }
  }
  return { action: "update", rules: merged }
}

const nowIso = () => new Date(FIXTURE_NOW).toISOString()

export function createFixtureIdp(deps: FixtureIdpDeps) {
  let seq = 100
  const nextId = (prefix: string) =>
    `${prefix}-${String(++seq).padStart(4, "0")}-4000-8000-000000000001`

  const sampleRealmId = deps.realms()[0]?.id ?? "realm-root"
  const sampleNode = deps.nodes().find((n) => n.realmId === sampleRealmId) ?? deps.nodes()[0]

  const connectors: IdpConnectorView[] = [
    {
      id: "11111111-1111-4111-8111-111111111111",
      name: "contoso-entra",
      kind: "entra",
      enabled: true,
      issuerUrl: "https://login.microsoftonline.com/00000000-0000-4000-8000-000000000099/v2.0",
      tenantId: "00000000-0000-4000-8000-000000000099",
      graphBaseUrl: "https://graph.microsoft.com",
      jwksUrl: null,
      clientId: "contoso-guardian-sync",
      hasClientSecret: true,
      hasWebhookSecret: true,
      hasScimToken: true,
      failMode: "fail-open-offline",
      autoQuarantineOnNonCompliant: true,
      autoBlockOnRevoke: false,
      autoRotateKeysOnRevoke: true,
      syncIntervalMinutes: 15,
      lastSyncAt: nowIso(),
      lastSyncStatus: "ok",
      lastSyncError: null,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    },
  ]

  const links: IdpIdentityLinkView[] = sampleNode
    ? [
        {
          id: "22222222-2222-4222-8222-222222222222",
          connectorId: connectors[0].id,
          realmId: sampleNode.realmId,
          nodeId: sampleNode.id,
          anchorId: sampleNode.anchorId,
          externalUserId: "entra-u-alice",
          upn: "alice@contoso.example",
          externalDeviceId: "intune-dev-042",
          groups: ["secops-admins", "finance-readers"],
          postureState: "compliant",
          userDisabled: false,
          lastVerifiedAt: nowIso(),
          updatedAt: nowIso(),
        },
      ]
    : []

  const mappings: IdpPolicyMappingView[] = [
    {
      id: "33333333-3333-4333-8333-333333333333",
      connectorId: connectors[0].id,
      realmId: sampleRealmId,
      groupName: "finance-readers",
      targetKind: "data-acl",
      targetKey: "finance-ledger",
      enabled: true,
      specTemplate: { action: "allow", ops: ["get", "list"], priority: 100, defaultDeny: true },
      lastCompiledAt: nowIso(),
      lastCompiledCount: links.length,
      updatedAt: nowIso(),
    },
    {
      id: "33333333-3333-4333-8333-333333333334",
      connectorId: connectors[0].id,
      realmId: sampleRealmId,
      groupName: "secops-admins",
      targetKind: "network-rules",
      targetKey: "",
      enabled: true,
      specTemplate: { action: "allow", dstPrefix: "10.20.0.0/24", proto: 6, portMin: 443, portMax: 443, priority: 120 },
      lastCompiledAt: nowIso(),
      lastCompiledCount: links.length,
      updatedAt: nowIso(),
    },
  ]

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  const compareStrings = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

  const provenanceFor: IdpProvenanceResolver = (realmId, targetKind, targetKey, sourceIdpRuleId, spec) => {
    const rawExact = typeof sourceIdpRuleId === "string" ? sourceIdpRuleId.trim() : ""
    const exactId = rawExact && UUID_RE.test(rawExact) ? rawExact.toLowerCase() : null
    const prefixes = new Set<string>()
    if (typeof spec === "object" && spec !== null && !Array.isArray(spec)) {
      const rules = (spec as { rules?: unknown }).rules
      if (Array.isArray(rules)) {
        for (const r of rules) {
          if (typeof r === "object" && r !== null && !Array.isArray(r)) {
            const p = idpMappingPrefixFromRuleId((r as { id?: unknown }).id as string | undefined)
            if (p) prefixes.add(p)
          }
        }
      }
    }
    if (exactId === null && prefixes.size === 0) return []
    const byId = new Map<string, IdpPolicyProvenance>()
    for (const m of mappings) {
      if (m.realmId !== realmId || m.targetKind !== targetKind || m.targetKey !== targetKey) continue
      const mIdLower = m.id.toLowerCase()
      const matched = (exactId !== null && mIdLower === exactId) || prefixes.has(mIdLower.slice(0, 8))
      if (!matched || byId.has(m.id)) continue
      const conn = connectors.find((c) => c.id === m.connectorId)
      if (!conn) continue
      byId.set(m.id, {
        mappingId: m.id,
        groupName: m.groupName,
        connectorName: conn.name,
      })
    }
    return [...byId.values()].sort(
      (a, b) =>
        compareStrings(a.groupName, b.groupName) ||
        compareStrings(a.connectorName, b.connectorName) ||
        compareStrings(a.mappingId, b.mappingId),
    )
  }

  const realmSettings = new Map<string, IdpRealmSettingsView>()
  const forwarders: SiemForwarderView[] = [
    {
      id: "44444444-4444-4444-8444-444444444444",
      name: "sentinel-primary",
      kind: "sentinel",
      enabled: true,
      endpointUrl: "https://sentinel.contoso.example/ingest",
      hasAuthToken: true,
      enrichIdentity: true,
      eventTypes: ["control_event", "data_op"],
      lastExportAt: nowIso(),
      lastExportStatus: "ok",
      lastExportError: null,
      lastExportCount: 18,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    },
  ]

  const VALID_CONNECTOR_KINDS = new Set(["entra", "oidc", "scim"])
  const VALID_SIEM_KINDS = new Set(["webhook", "sentinel", "splunk"])
  const VALID_SIEM_EVENT_TYPES = new Set(["control_event", "data_op"])
  const VALID_WORKLOAD_ROLES = new Set(["member", "gateway", "observer"])
  const VALID_DATA_OPS = new Set(["get", "put", "delete", "list", "admin"])

  function checkSecret(val: unknown, label: string, minLen = 16, maxLen = 512) {
    if (val === undefined || val === null) return
    if (typeof val !== "string" || val.length < minLen || val.length > maxLen) {
      throw deps.refusal(400, `${label} must be a string of ${minLen}..${maxLen} characters.`)
    }
  }

  function checkUrl(val: unknown, label: string) {
    if (val === undefined || val === null) return
    if (typeof val !== "string") {
      throw deps.refusal(400, `${label} must be a string.`)
    }
    if (val.trim() && !isValidHttpsUrlClient(val)) {
      throw deps.refusal(400, `${label} must be a valid public HTTPS URL without credentials or fragments.`)
    }
  }

  function checkSyncInterval(val: number | undefined) {
    if (val !== undefined && (!Number.isInteger(val) || val < 5 || val > 1440)) {
      throw deps.refusal(400, "syncIntervalMinutes must be an integer 5..1440.")
    }
  }

  function checkMappingTemplate(targetKind: string, tmpl: Record<string, unknown>) {
    if (tmpl.action !== "allow" && tmpl.action !== "deny") {
      throw deps.refusal(400, 'specTemplate.action must be explicitly "allow" or "deny".')
    }
    const prio = tmpl.priority === undefined ? 100 : tmpl.priority
    if (typeof prio !== "number" || !Number.isInteger(prio) || prio < 0 || prio > 65535) {
      throw deps.refusal(400, "specTemplate.priority must be an integer 0..65535.")
    }
    if (tmpl.defaultDeny !== undefined && typeof tmpl.defaultDeny !== "boolean") {
      throw deps.refusal(400, "specTemplate.defaultDeny must be a boolean.")
    }
    if (targetKind === "data-acl") {
      if (!Array.isArray(tmpl.ops) || tmpl.ops.length === 0 || tmpl.ops.some((o) => typeof o !== "string" || !VALID_DATA_OPS.has(o))) {
        throw deps.refusal(400, "specTemplate.ops must be a non-empty array of valid data operations.")
      }
      if (tmpl.keyPrefix !== undefined) {
        if (typeof tmpl.keyPrefix !== "string") {
          throw deps.refusal(400, "specTemplate.keyPrefix must be a string.")
        }
        if (tmpl.keyPrefix !== "") {
          const kpErr = validateKeyPrefix(tmpl.keyPrefix)
          if (kpErr) throw deps.refusal(400, kpErr)
        }
      }
      if (tmpl.requireJitDekWrap !== undefined && typeof tmpl.requireJitDekWrap !== "boolean") {
        throw deps.refusal(400, "specTemplate.requireJitDekWrap must be a boolean.")
      }
    } else {
      if (tmpl.dstCidr !== undefined) {
        throw deps.refusal(400, "specTemplate.dstCidr is not supported; use dstPrefix.")
      }
      if (tmpl.dstPrefix !== undefined && typeof tmpl.dstPrefix !== "string") {
        throw deps.refusal(400, "specTemplate.dstPrefix must be a string.")
      }
      const dst = typeof tmpl.dstPrefix === "string" ? tmpl.dstPrefix.trim() : ""
      if (dst !== "" && !isValidCidr(dst)) {
        throw deps.refusal(400, "specTemplate.dstPrefix must be a valid CIDR.")
      }
      if (tmpl.proto !== undefined && (typeof tmpl.proto !== "number" || !Number.isInteger(tmpl.proto) || tmpl.proto < 0 || tmpl.proto > 255)) {
        throw deps.refusal(400, "specTemplate.proto must be an integer 0..255.")
      }
      const rawMin = tmpl.portMin ?? tmpl.portStart
      const rawMax = tmpl.portMax ?? tmpl.portEnd
      const pMin = rawMin === undefined ? 0 : rawMin
      const pMax = rawMax === undefined ? pMin : rawMax
      if (typeof pMin !== "number" || !Number.isInteger(pMin) || typeof pMax !== "number" || !Number.isInteger(pMax)) {
        throw deps.refusal(400, "specTemplate portMin/portMax must be integers.")
      }
      if (!((pMin === 0 && pMax === 0) || (pMin >= 1 && pMax >= pMin && pMax <= 65535))) {
        throw deps.refusal(400, "specTemplate portMin/portMax must be both 0 or 1 <= portMin <= portMax <= 65535.")
      }
    }
  }

  function settingsFor(realmId: string): IdpRealmSettingsView {
    return (
      realmSettings.get(realmId) ?? {
        realmId,
        credentialLifetimeHours: null,
        requireCompliantPostureOnRenew: false,
        workloadIdentityEnabled: false,
        workloadIssuerUrl: null,
        workloadAudience: null,
        workloadJwksUrl: null,
        workloadAllowedTaints: [],
        workloadDefaultRole: "member",
        updatedAt: null,
      }
    )
  }

  function handle(
    method: string,
    parts: string[],
    query: URLSearchParams,
    body: unknown,
    canWrite: boolean,
  ): unknown {
    const requireWrite = () => {
      if (!canWrite) throw deps.refusal(403, "Forbidden resource")
    }
    const [, sub, id, action] = parts

    if (sub === "status" && method === "GET") {
      return {
        enabled: true,
        connectorCount: connectors.length,
        activeLinks: links.length,
        activeMappings: mappings.filter((m) => m.enabled).length,
      }
    }

    if (sub === "connectors") {
      if (method === "GET" && !id) return connectors
      if (method === "POST" && !id) {
        requireWrite()
        const input = (body ?? {}) as CreateIdpConnectorInput
        const name = input.name?.trim() ?? ""
        if (name.length < 2 || name.length > 64) {
          throw deps.refusal(400, "Connector name must be 2..64 characters.")
        }
        if (!VALID_CONNECTOR_KINDS.has(input.kind)) {
          throw deps.refusal(400, "kind must be one of entra, oidc, scim.")
        }
        checkSecret(input.clientSecret, "clientSecret", 0, 4096)
        checkSecret(input.webhookSecret, "webhookSecret")
        checkSecret(input.scimToken, "scimToken")
        checkSyncInterval(input.syncIntervalMinutes)
        checkUrl(input.issuerUrl, "issuerUrl")
        checkUrl(input.graphBaseUrl, "graphBaseUrl")
        checkUrl(input.jwksUrl, "jwksUrl")
        const created: IdpConnectorView = {
          id: nextId("11111111"),
          name,
          kind: input.kind,
          enabled: input.enabled ?? true,
          issuerUrl: input.issuerUrl?.trim() || null,
          tenantId: input.tenantId?.trim() || null,
          graphBaseUrl: input.graphBaseUrl?.trim() || null,
          jwksUrl: input.jwksUrl?.trim() || null,
          clientId: input.clientId?.trim() || null,
          hasClientSecret: Boolean(input.clientSecret),
          hasWebhookSecret: Boolean(input.webhookSecret),
          hasScimToken: Boolean(input.scimToken),
          failMode: input.failMode ?? "fail-open-offline",
          autoQuarantineOnNonCompliant: input.autoQuarantineOnNonCompliant ?? true,
          autoBlockOnRevoke: input.autoBlockOnRevoke ?? false,
          autoRotateKeysOnRevoke: input.autoRotateKeysOnRevoke ?? false,
          syncIntervalMinutes: input.syncIntervalMinutes ?? 15,
          lastSyncAt: null,
          lastSyncStatus: "never",
          lastSyncError: null,
          createdAt: nowIso(),
          updatedAt: nowIso(),
        }
        connectors.push(created)
        return created
      }
      const idx = connectors.findIndex((c) => c.id === id)
      if (idx < 0) throw deps.refusal(404, "IdP connector not found.")
      if (method === "PUT" && !action) {
        requireWrite()
        const input = (body ?? {}) as UpdateIdpConnectorInput
        if (input.name !== undefined) {
          const n = input.name.trim()
          if (n.length < 2 || n.length > 64) {
            throw deps.refusal(400, "Connector name must be 2..64 characters.")
          }
        }
        checkSecret(input.clientSecret, "clientSecret", 0, 4096)
        checkSecret(input.webhookSecret, "webhookSecret")
        checkSecret(input.scimToken, "scimToken")
        checkSyncInterval(input.syncIntervalMinutes)
        checkUrl(input.issuerUrl, "issuerUrl")
        checkUrl(input.graphBaseUrl, "graphBaseUrl")
        checkUrl(input.jwksUrl, "jwksUrl")
        const cur = connectors[idx]
        const updated: IdpConnectorView = {
          ...cur,
          name: input.name !== undefined ? input.name.trim() : cur.name,
          enabled: input.enabled ?? cur.enabled,
          issuerUrl: input.issuerUrl !== undefined ? input.issuerUrl?.trim() || null : cur.issuerUrl,
          tenantId: input.tenantId !== undefined ? input.tenantId?.trim() || null : cur.tenantId,
          graphBaseUrl: input.graphBaseUrl !== undefined ? input.graphBaseUrl?.trim() || null : cur.graphBaseUrl,
          jwksUrl: input.jwksUrl !== undefined ? input.jwksUrl?.trim() || null : cur.jwksUrl,
          clientId: input.clientId !== undefined ? input.clientId?.trim() || null : cur.clientId,
          hasClientSecret: input.clientSecret !== undefined ? Boolean(input.clientSecret) : cur.hasClientSecret,
          hasWebhookSecret: input.webhookSecret !== undefined ? Boolean(input.webhookSecret) : cur.hasWebhookSecret,
          hasScimToken: input.scimToken !== undefined ? Boolean(input.scimToken) : cur.hasScimToken,
          failMode: input.failMode ?? cur.failMode,
          autoQuarantineOnNonCompliant: input.autoQuarantineOnNonCompliant ?? cur.autoQuarantineOnNonCompliant,
          autoBlockOnRevoke: input.autoBlockOnRevoke ?? cur.autoBlockOnRevoke,
          autoRotateKeysOnRevoke: input.autoRotateKeysOnRevoke ?? cur.autoRotateKeysOnRevoke,
          syncIntervalMinutes: input.syncIntervalMinutes ?? cur.syncIntervalMinutes,
          updatedAt: nowIso(),
        }
        connectors[idx] = updated
        return updated
      }
      if (method === "DELETE" && !action) {
        requireWrite()
        connectors.splice(idx, 1)
        for (let i = links.length - 1; i >= 0; i--) {
          if (links[i].connectorId === id) links.splice(i, 1)
        }
        for (let i = mappings.length - 1; i >= 0; i--) {
          if (mappings[i].connectorId === id) {
            const [removed] = mappings.splice(i, 1)
            deps.onDeleteMapping?.(removed)
          }
        }
        return { id, deleted: true }
      }
      if (method === "POST" && action === "sync") {
        requireWrite()
        const cur = connectors[idx]
        if (!cur.enabled) throw deps.refusal(409, "IdP connector is disabled.")
        const updated = { ...cur, lastSyncAt: nowIso(), lastSyncStatus: "ok" as const, lastSyncError: null }
        connectors[idx] = updated
        const updatedLinks = links.filter((l) => l.connectorId === id).length
        deps.recordEvent(sampleRealmId, null, "idp-synced", {
          connectorId: id,
          connectorKind: cur.kind,
          updatedLinks,
          status: "ok",
        })
        return { connector: updated, updatedLinks, error: null }
      }
    }

    if (sub === "links") {
      if (method === "GET" && !id) {
        const connectorId = query.get("connectorId")?.trim() || ""
        const realmId = query.get("realmId")?.trim() || ""
        return links.filter(
          (l) =>
            (!connectorId || l.connectorId === connectorId) &&
            (!realmId || l.realmId === realmId),
        )
      }
      if (method === "POST" && !id) {
        requireWrite()
        const input = (body ?? {}) as UpsertIdpIdentityLinkInput
        if (!connectors.some((c) => c.id === input.connectorId)) {
          throw deps.refusal(404, "IdP connector not found.")
        }
        const node = deps.nodes().find((n) => n.id === input.nodeId)
        if (!node) throw deps.refusal(404, "Node not found.")
        const normalizedGroups =
          input.groups !== undefined
            ? [...new Set(input.groups.map((g) => g.trim()).filter(Boolean))]
            : undefined
        const existingIdx = links.findIndex((l) => l.connectorId === input.connectorId && l.nodeId === node.id)
        const prev = existingIdx >= 0 ? links[existingIdx] : null
        const saved: IdpIdentityLinkView = {
          id: prev ? prev.id : nextId("22222222"),
          connectorId: input.connectorId,
          realmId: node.realmId,
          nodeId: node.id,
          anchorId: node.anchorId,
          externalUserId:
            input.externalUserId !== undefined
              ? input.externalUserId?.trim() || null
              : (prev?.externalUserId ?? null),
          upn: input.upn !== undefined ? input.upn?.trim() || null : (prev?.upn ?? null),
          externalDeviceId:
            input.externalDeviceId !== undefined
              ? input.externalDeviceId?.trim() || null
              : (prev?.externalDeviceId ?? null),
          groups: normalizedGroups !== undefined ? normalizedGroups : (prev?.groups ?? []),
          postureState: input.postureState ?? prev?.postureState ?? "unknown",
          userDisabled: input.userDisabled ?? prev?.userDisabled ?? false,
          lastVerifiedAt: nowIso(),
          updatedAt: nowIso(),
        }
        if (existingIdx >= 0) links[existingIdx] = saved
        else links.push(saved)
        return saved
      }
      if (method === "DELETE" && id) {
        requireWrite()
        const idx = links.findIndex((l) => l.id === id)
        if (idx < 0) throw deps.refusal(404, "Identity link not found.")
        links.splice(idx, 1)
        return { id, deleted: true }
      }
    }

    if (sub === "mappings") {
      if (method === "GET" && !id) {
        const connectorId = query.get("connectorId")?.trim() || ""
        const realmId = query.get("realmId")?.trim() || ""
        return mappings.filter(
          (m) =>
            (!connectorId || m.connectorId === connectorId) &&
            (!realmId || m.realmId === realmId),
        )
      }
      if (method === "POST" && !id) {
        requireWrite()
        const input = (body ?? {}) as CreateIdpPolicyMappingInput
        if (!connectors.some((c) => c.id === input.connectorId)) {
          throw deps.refusal(404, "IdP connector not found.")
        }
        if (!deps.realms().some((r) => r.id === input.realmId)) {
          throw deps.refusal(404, "Realm not found.")
        }
        if (!input.groupName?.trim()) throw deps.refusal(400, "groupName is required.")
        if (input.targetKind !== "data-acl" && input.targetKind !== "network-rules") {
          throw deps.refusal(400, 'targetKind must be "data-acl" or "network-rules".')
        }
        const targetKey = input.targetKey?.trim() ?? ""
        if (input.targetKind === "network-rules" && targetKey !== "") {
          throw deps.refusal(400, "targetKey must be empty for realm-wide network-rules mappings.")
        }
        if (input.targetKind === "data-acl" && targetKey !== "") {
          const bucketErr = validateBucketName(targetKey)
          if (bucketErr) throw deps.refusal(400, bucketErr)
        }
        const tmpl = input.specTemplate ?? {}
        checkMappingTemplate(input.targetKind, tmpl)
        const saved: IdpPolicyMappingView = {
          id: nextId("33333333"),
          connectorId: input.connectorId,
          realmId: input.realmId,
          groupName: input.groupName.trim().toLowerCase(),
          targetKind: input.targetKind,
          targetKey,
          enabled: input.enabled ?? true,
          specTemplate: tmpl,
          lastCompiledAt: null,
          lastCompiledCount: 0,
          updatedAt: nowIso(),
        }
        mappings.push(saved)
        return saved
      }
      const idx = mappings.findIndex((m) => m.id === id)
      if (idx < 0) throw deps.refusal(404, "Policy mapping not found.")
      if (method === "PUT" && !action) {
        requireWrite()
        const input = (body ?? {}) as { enabled?: boolean; specTemplate?: Record<string, unknown> }
        const cur = mappings[idx]
        if (input.specTemplate !== undefined) {
          checkMappingTemplate(cur.targetKind, input.specTemplate)
        }
        const updated: IdpPolicyMappingView = {
          ...cur,
          enabled: input.enabled ?? cur.enabled,
          specTemplate: input.specTemplate ?? cur.specTemplate,
          updatedAt: nowIso(),
        }
        mappings[idx] = updated
        return updated
      }
      if (method === "DELETE" && !action) {
        requireWrite()
        deps.onDeleteMapping?.(mappings[idx])
        mappings.splice(idx, 1)
        return { id, deleted: true }
      }
      if (method === "POST" && action === "compile") {
        requireWrite()
        const m = mappings[idx]
        const dryRun = query.get("dryRun") === "true"
        if (!dryRun && !m.enabled) {
          throw deps.refusal(409, "Cannot compile a disabled policy mapping; enable it first.")
        }
        const matchedAnchorIds = [
          ...new Set(
            links
              .filter(
                (l) =>
                  l.connectorId === m.connectorId &&
                  l.realmId === m.realmId &&
                  !l.userDisabled &&
                  l.postureState !== "non_compliant" &&
                  l.groups.some((g) => g.toLowerCase() === m.groupName.toLowerCase()),
              )
              .map((l) => l.anchorId),
          ),
        ].sort()
        if (!dryRun) {
          const nextMapping = {
            ...m,
            lastCompiledAt: nowIso(),
            lastCompiledCount: matchedAnchorIds.length,
            updatedAt: nowIso(),
          }
          deps.onCompileMapping?.(nextMapping, matchedAnchorIds)
          mappings[idx] = nextMapping
          deps.recordEvent(m.realmId, null, "idp-policy-compiled", {
            mappingId: m.id,
            targetKind: m.targetKind,
            targetKey: m.targetKey,
            matchedCount: matchedAnchorIds.length,
          })
        }
        const preview: IdpCompilePreview = {
          mappingId: m.id,
          realmId: m.realmId,
          groupName: m.groupName,
          targetKind: m.targetKind,
          targetKey: m.targetKey,
          matchedAnchorIds,
          ruleCount: matchedAnchorIds.length,
        }
        return preview
      }
    }

    if (sub === "realms" && id && action === "settings") {
      if (!deps.realms().some((r) => r.id === id)) {
        throw deps.refusal(404, "Realm not found.")
      }
      if (method === "GET") return settingsFor(id)
      if (method === "PUT") {
        requireWrite()
        const input = (body ?? {}) as UpdateIdpRealmSettingsInput
        if (input.credentialLifetimeHours !== undefined && input.credentialLifetimeHours !== null) {
          const hrs = input.credentialLifetimeHours
          if (!Number.isInteger(hrs) || hrs < 1 || hrs > 2160) {
            throw deps.refusal(400, "credentialLifetimeHours must be an integer 1..2160.")
          }
        }
        if (input.workloadDefaultRole !== undefined && !VALID_WORKLOAD_ROLES.has(input.workloadDefaultRole)) {
          throw deps.refusal(400, "workloadDefaultRole must be member, gateway, or observer.")
        }
        checkUrl(input.workloadIssuerUrl ?? undefined, "workloadIssuerUrl")
        checkUrl(input.workloadJwksUrl ?? undefined, "workloadJwksUrl")
        const cur = settingsFor(id)
        const next: IdpRealmSettingsView = {
          realmId: id,
          credentialLifetimeHours:
            input.credentialLifetimeHours !== undefined
              ? input.credentialLifetimeHours
              : cur.credentialLifetimeHours,
          requireCompliantPostureOnRenew:
            input.requireCompliantPostureOnRenew ?? cur.requireCompliantPostureOnRenew,
          workloadIdentityEnabled: input.workloadIdentityEnabled ?? cur.workloadIdentityEnabled,
          workloadIssuerUrl:
            input.workloadIssuerUrl !== undefined
              ? input.workloadIssuerUrl?.trim() || null
              : cur.workloadIssuerUrl,
          workloadAudience:
            input.workloadAudience !== undefined
              ? input.workloadAudience?.trim() || null
              : cur.workloadAudience,
          workloadJwksUrl:
            input.workloadJwksUrl !== undefined
              ? input.workloadJwksUrl?.trim() || null
              : cur.workloadJwksUrl,
          workloadAllowedTaints:
            input.workloadAllowedTaints !== undefined
              ? [...new Set(input.workloadAllowedTaints.map((t) => t.trim()).filter(Boolean))]
              : cur.workloadAllowedTaints,
          workloadDefaultRole: input.workloadDefaultRole ?? cur.workloadDefaultRole,
          updatedAt: nowIso(),
        }
        realmSettings.set(id, next)
        return next
      }
    }

    if (sub === "siem") {
      if (method === "GET" && !id) return forwarders
      if (method === "POST" && !id) {
        requireWrite()
        const input = (body ?? {}) as CreateSiemForwarderInput
        const name = input.name?.trim() ?? ""
        if (name.length < 2 || name.length > 64) {
          throw deps.refusal(400, "Forwarder name must be 2..64 characters.")
        }
        if (!VALID_SIEM_KINDS.has(input.kind)) {
          throw deps.refusal(400, "kind must be one of webhook, sentinel, splunk.")
        }
        if (input.eventTypes !== undefined) {
          if (!Array.isArray(input.eventTypes) || input.eventTypes.length === 0 || input.eventTypes.some((t) => !VALID_SIEM_EVENT_TYPES.has(t))) {
            throw deps.refusal(400, "eventTypes must be a non-empty array of control_event or data_op.")
          }
        }
        if (typeof input.endpointUrl !== "string" || !isValidHttpsUrlClient(input.endpointUrl)) {
          throw deps.refusal(400, "endpointUrl must be a valid public HTTPS URL without credentials or fragments.")
        }
        checkSecret(input.authToken, "authToken", 0, 4096)
        const created: SiemForwarderView = {
          id: nextId("44444444"),
          name,
          kind: input.kind,
          enabled: input.enabled ?? false,
          endpointUrl: input.endpointUrl.trim(),
          hasAuthToken: Boolean(input.authToken),
          enrichIdentity: input.enrichIdentity ?? true,
          eventTypes: input.eventTypes ?? ["control_event", "data_op"],
          lastExportAt: null,
          lastExportStatus: "never",
          lastExportError: null,
          lastExportCount: 0,
          createdAt: nowIso(),
          updatedAt: nowIso(),
        }
        forwarders.push(created)
        return created
      }
      const idx = forwarders.findIndex((f) => f.id === id)
      if (idx < 0) throw deps.refusal(404, "SIEM forwarder not found.")
      if (method === "PUT" && !action) {
        requireWrite()
        const input = (body ?? {}) as {
          name?: string
          enabled?: boolean
          endpointUrl?: string
          authToken?: string | null
          enrichIdentity?: boolean
          eventTypes?: string[]
        }
        if (input.name !== undefined) {
          const n = input.name.trim()
          if (n.length < 2 || n.length > 64) {
            throw deps.refusal(400, "Forwarder name must be 2..64 characters.")
          }
        }
        if (input.eventTypes !== undefined) {
          if (!Array.isArray(input.eventTypes) || input.eventTypes.length === 0 || input.eventTypes.some((t) => !VALID_SIEM_EVENT_TYPES.has(t))) {
            throw deps.refusal(400, "eventTypes must be a non-empty array of control_event or data_op.")
          }
        }
        if (
          input.endpointUrl !== undefined &&
          (typeof input.endpointUrl !== "string" || !isValidHttpsUrlClient(input.endpointUrl))
        ) {
          throw deps.refusal(400, "endpointUrl must be a valid public HTTPS URL without credentials or fragments.")
        }
        checkSecret(input.authToken, "authToken", 0, 4096)
        const cur = forwarders[idx]
        const updated: SiemForwarderView = {
          ...cur,
          name: input.name !== undefined ? input.name.trim() : cur.name,
          enabled: input.enabled ?? cur.enabled,
          endpointUrl: input.endpointUrl !== undefined ? input.endpointUrl.trim() : cur.endpointUrl,
          hasAuthToken: input.authToken !== undefined ? Boolean(input.authToken) : cur.hasAuthToken,
          enrichIdentity: input.enrichIdentity ?? cur.enrichIdentity,
          eventTypes: input.eventTypes ?? cur.eventTypes,
          updatedAt: nowIso(),
        }
        forwarders[idx] = updated
        return updated
      }
      if (method === "DELETE" && !action) {
        requireWrite()
        forwarders.splice(idx, 1)
        return { id, deleted: true }
      }
      if (method === "POST" && action === "export") {
        requireWrite()
        const cur = forwarders[idx]
        if (!cur.enabled) throw deps.refusal(409, "SIEM forwarder is disabled.")
        const updated: SiemForwarderView = {
          ...cur,
          lastExportAt: nowIso(),
          lastExportStatus: "ok",
          lastExportError: null,
          lastExportCount: 12,
          updatedAt: nowIso(),
        }
        forwarders[idx] = updated
        deps.recordEvent(sampleRealmId, null, "siem-exported", { forwarderId: id, kind: cur.kind, sent: 12 })
        return { forwarder: updated, sent: 12, error: null }
      }
    }

    throw deps.refusal(404, `No IdP fixture for ${method} /${parts.join("/")}.`)
  }

  return { handle, provenanceFor }
}
