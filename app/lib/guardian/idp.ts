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

export function isValidHttpsUrlClient(value: string): boolean {
  const t = value.trim()
  if (!t) return false
  try {
    const u = new URL(t)
    return u.protocol === "https:" && !u.username && !u.password && !u.hash
  } catch {
    return false
  }
}
