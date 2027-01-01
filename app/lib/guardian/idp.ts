/**
 * Client-side types and helpers for PR 5 optional Enterprise IdP connectors,
 * identity links, group -> policy/ACL mappings, per-realm renewal & workload
 * identity settings, and outbound SIEM forwarders (`/idp/*`).
 *
 * Strictly human-only (`idp-integrations:read` / `write`); secrets are never
 * returned by the API — only `has*` booleans.
 */

export type IdpConnectorKind = "entra" | "oidc" | "scim"
export type IdpFailMode = "fail-open-offline" | "fail-closed"
export type IdpSyncStatus = "never" | "ok" | "degraded" | "error"
export type IdpPostureState = "unknown" | "compliant" | "non_compliant"
export type IdpMappingTargetKind = "network-rules" | "data-acl"
export type SiemForwarderKind = "webhook" | "sentinel" | "splunk"

export interface IdpPolicyProvenance {
  mappingId: string
  groupName: string
  connectorName: string
}

export interface IdpListFilters {
  connectorId?: string
  realmId?: string
}

export interface UpdateIdpPolicyMappingInput {
  enabled?: boolean
  specTemplate?: Record<string, unknown>
}

export interface UpdateSiemForwarderInput {
  name?: string
  enabled?: boolean
  endpointUrl?: string
  authToken?: string | null
  enrichIdentity?: boolean
  eventTypes?: string[]
}

export interface IdpStatusView {
  enabled: boolean
  connectorCount: number
  activeLinks: number
  activeMappings: number
}

export interface IdpConnectorView {
  id: string
  name: string
  kind: IdpConnectorKind
  enabled: boolean
  issuerUrl: string | null
  tenantId: string | null
  graphBaseUrl: string | null
  jwksUrl: string | null
  clientId: string | null
  hasClientSecret: boolean
  hasWebhookSecret: boolean
  hasScimToken: boolean
  failMode: IdpFailMode
  autoQuarantineOnNonCompliant: boolean
  autoBlockOnRevoke: boolean
  autoRotateKeysOnRevoke: boolean
  syncIntervalMinutes: number
  lastSyncAt: string | null
  lastSyncStatus: IdpSyncStatus
  lastSyncError: string | null
  createdAt: string
  updatedAt: string
}

export interface CreateIdpConnectorInput {
  name: string
  kind: IdpConnectorKind
  enabled?: boolean
  issuerUrl?: string
  tenantId?: string
  graphBaseUrl?: string
  jwksUrl?: string
  clientId?: string
  clientSecret?: string
  webhookSecret?: string
  scimToken?: string
  failMode?: IdpFailMode
  autoQuarantineOnNonCompliant?: boolean
  autoBlockOnRevoke?: boolean
  autoRotateKeysOnRevoke?: boolean
  syncIntervalMinutes?: number
}

export type UpdateIdpConnectorInput = Partial<Omit<CreateIdpConnectorInput, "kind">>

export interface IdpIdentityLinkView {
  id: string
  connectorId: string
  realmId: string
  nodeId: string
  anchorId: string
  externalUserId: string | null
  upn: string | null
  externalDeviceId: string | null
  groups: string[]
  postureState: IdpPostureState
  userDisabled: boolean
  lastVerifiedAt: string | null
  updatedAt: string
}

export interface UpsertIdpIdentityLinkInput {
  connectorId: string
  nodeId: string
  externalUserId?: string
  upn?: string
  externalDeviceId?: string
  groups?: string[]
  postureState?: IdpPostureState
  userDisabled?: boolean
}

export interface IdpPolicyMappingView {
  id: string
  connectorId: string
  realmId: string
  groupName: string
  targetKind: IdpMappingTargetKind
  targetKey: string
  enabled: boolean
  specTemplate: Record<string, unknown>
  lastCompiledAt: string | null
  lastCompiledCount: number
  updatedAt: string
}

export interface CreateIdpPolicyMappingInput {
  connectorId: string
  realmId: string
  groupName: string
  targetKind: IdpMappingTargetKind
  targetKey?: string
  enabled?: boolean
  specTemplate: Record<string, unknown>
}

export interface IdpCompilePreview {
  mappingId: string
  realmId: string
  groupName: string
  targetKind: IdpMappingTargetKind
  targetKey: string
  matchedAnchorIds: string[]
  ruleCount: number
}

export interface IdpRealmSettingsView {
  realmId: string
  credentialLifetimeHours: number | null
  requireCompliantPostureOnRenew: boolean
  workloadIdentityEnabled: boolean
  workloadIssuerUrl: string | null
  workloadAudience: string | null
  workloadJwksUrl: string | null
  workloadAllowedTaints: string[]
  workloadDefaultRole: "member" | "gateway" | "observer"
  updatedAt: string | null
}

export type UpdateIdpRealmSettingsInput = Partial<
  Omit<IdpRealmSettingsView, "realmId" | "updatedAt">
>

export interface SiemForwarderView {
  id: string
  name: string
  kind: SiemForwarderKind
  enabled: boolean
  endpointUrl: string
  hasAuthToken: boolean
  enrichIdentity: boolean
  eventTypes: string[]
  lastExportAt: string | null
  lastExportStatus: IdpSyncStatus
  lastExportError: string | null
  lastExportCount: number
  createdAt: string
  updatedAt: string
}

export interface CreateSiemForwarderInput {
  name: string
  kind: SiemForwarderKind
  enabled?: boolean
  endpointUrl: string
  authToken?: string
  enrichIdentity?: boolean
  eventTypes?: string[]
}

export const IDP_KIND_LABEL: Record<IdpConnectorKind, string> = {
  entra: "Microsoft Entra ID / Intune",
  oidc: "Generic OIDC",
  scim: "Generic SCIM 2.0",
}

export const SIEM_KIND_LABEL: Record<SiemForwarderKind, string> = {
  webhook: "HTTPS Webhook",
  sentinel: "Microsoft Sentinel",
  splunk: "Splunk HEC",
}

export const POSTURE_LABEL: Record<IdpPostureState, string> = {
  unknown: "Unknown",
  compliant: "Compliant",
  non_compliant: "Non-compliant",
}

export const MAPPING_TARGET_LABEL: Record<IdpMappingTargetKind, string> = {
  "network-rules": "Network rules",
  "data-acl": "Data bucket ACL",
}

function isBlockedIpv4(host: string): boolean {
  const parts = host.split(".")
  if (parts.length !== 4) return false
  const octets = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : -1))
  if (octets.some((o) => o < 0 || o > 255)) return false
  const [a, b] = octets
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  )
}

function isBlockedIpv6(raw: string): boolean {
  const h = raw.replace(/^\[|\]$/g, "").toLowerCase()
  if (!h.includes(":")) return false
  const [main, zone] = h.split("%")
  if (zone !== undefined) return true
  const lower = main
  if (lower === "::" || lower === "::1") return true
  // Expand IPv6 into 8 16-bit groups (supporting dotted-quad suffix)
  const v4Tail = lower.match(/:(\d+\.\d+\.\d+\.\d+)$/)
  let expanded = lower
  if (v4Tail) {
    const o = v4Tail[1].split(".").map(Number)
    if (o.length === 4 && o.every((n) => n >= 0 && n <= 255)) {
      const hi = ((o[0] << 8) | o[1]).toString(16)
      const lo = ((o[2] << 8) | o[3]).toString(16)
      expanded = lower.slice(0, v4Tail.index! + 1) + `${hi}:${lo}`
    }
  }
  const halves = expanded.split("::")
  if (halves.length > 2) return true
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : []
  const right = halves[1] ? halves[1].split(":").filter(Boolean) : []
  const fill = 8 - left.length - right.length
  if (halves.length === 2 ? fill < 0 : left.length !== 8) return true
  const groups = [
    ...left,
    ...Array.from({ length: Math.max(0, fill) }, () => "0"),
    ...right,
  ].map((g) => parseInt(g, 16))
  if (groups.some((g) => Number.isNaN(g) || g < 0 || g > 0xffff)) return true
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups
  // ::/128, ::1/128, ::ffff:0:0/96 (v4-mapped), ::ffff:0:0:0/96 (v4-translated), ::a.b.c.d (v4-compat)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return true
  }
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return true
  }
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
    return true
  }
  // fc00::/7 (ULA), fe80::/10 (link-local), ff00::/8 (multicast)
  if ((g0 & 0xfe00) === 0xfc00 || (g0 & 0xffc0) === 0xfe80 || (g0 & 0xff00) === 0xff00) {
    return true
  }
  // 64:ff9b::/96 (NAT64), 64:ff9b:1::/48 (NAT64 local-use), 2002::/16 (6to4), 2001::/32 (Teredo)
  if (g0 === 0x0064 && g1 === 0xff9b && ((g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) || g2 === 1)) {
    return true
  }
  if (g0 === 0x2002 || (g0 === 0x2001 && g1 === 0)) {
    return true
  }
  void g6
  void g7
  return false
}

export function isValidHttpsUrlClient(value: string, maxLen = 512): boolean {
  const t = value.trim()
  if (!t || t.length > maxLen) return false
  for (let i = 0; i < t.length; i++) {
    const code = t.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return false
  }
  try {
    const u = new URL(t)
    if (u.protocol !== "https:" || u.username || u.password || u.hash) return false
    const host = u.hostname.toLowerCase().replace(/\.+$/, "")
    if (!host || host === "localhost" || host.endsWith(".localhost")) return false
    if (isBlockedIpv4(host) || isBlockedIpv6(host)) return false
    return true
  } catch {
    return false
  }
}
