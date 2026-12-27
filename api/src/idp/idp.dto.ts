import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

import { AbsentOrSet, NAME, trim } from '../common/dto';
import { TAINT } from '../conflux-node/conflux-node.dto';

import type {
  IdpConnectorKind,
  IdpConnectorRow,
  IdpFailMode,
  IdpIdentityLinkRow,
  IdpMappingTargetKind,
  IdpPolicyMappingRow,
  IdpPostureState,
  IdpRealmSettingsRow,
  IdpSyncStatus,
  SiemForwarderKind,
  SiemForwarderRow,
} from '../database/schema';

export const IDP_CONNECTOR_KINDS = ['entra', 'oidc', 'scim'] as const;
export const IDP_FAIL_MODES = ['fail-open-offline', 'fail-closed'] as const;
export const IDP_POSTURE_STATES = [
  'compliant',
  'non_compliant',
  'unknown',
] as const;
export const IDP_MAPPING_TARGET_KINDS = ['network-rules', 'data-acl'] as const;
export const SIEM_FORWARDER_KINDS = ['webhook', 'sentinel', 'splunk'] as const;
export const SIEM_EVENT_TYPES = ['control_event', 'data_op'] as const;

export class CreateIdpConnectorDto {
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  name!: string;

  @IsIn(IDP_CONNECTOR_KINDS)
  kind!: IdpConnectorKind;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  issuerUrl?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  tenantId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  graphBaseUrl?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  jwksUrl?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  clientId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(4096)
  clientSecret?: string | null;

  @IsOptional()
  @IsString()
  @MinLength(16)
  @MaxLength(512)
  webhookSecret?: string | null;

  @IsOptional()
  @IsString()
  @MinLength(16)
  @MaxLength(512)
  scimToken?: string | null;

  @IsOptional()
  @IsIn(IDP_FAIL_MODES)
  failMode?: IdpFailMode;

  @IsOptional()
  @IsBoolean()
  autoQuarantineOnNonCompliant?: boolean;

  @IsOptional()
  @IsBoolean()
  autoBlockOnRevoke?: boolean;

  @IsOptional()
  @IsBoolean()
  autoRotateKeysOnRevoke?: boolean;

  @IsOptional()
  @IsInt()
  @Min(5)
  @Max(1440)
  syncIntervalMinutes?: number;
}

export class UpdateIdpConnectorDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  name?: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  issuerUrl?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  tenantId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  graphBaseUrl?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  jwksUrl?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  clientId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(4096)
  clientSecret?: string | null;

  @IsOptional()
  @IsString()
  @MinLength(16)
  @MaxLength(512)
  webhookSecret?: string | null;

  @IsOptional()
  @IsString()
  @MinLength(16)
  @MaxLength(512)
  scimToken?: string | null;

  @IsOptional()
  @IsIn(IDP_FAIL_MODES)
  failMode?: IdpFailMode;

  @IsOptional()
  @IsBoolean()
  autoQuarantineOnNonCompliant?: boolean;

  @IsOptional()
  @IsBoolean()
  autoBlockOnRevoke?: boolean;

  @IsOptional()
  @IsBoolean()
  autoRotateKeysOnRevoke?: boolean;

  @IsOptional()
  @IsInt()
  @Min(5)
  @Max(1440)
  syncIntervalMinutes?: number;
}

export class UpsertIdpIdentityLinkDto {
  @IsUUID('4')
  connectorId!: string;

  @IsUUID('4')
  nodeId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  externalUserId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  upn?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  externalDeviceId?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(256)
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  groups?: string[];

  @IsOptional()
  @IsIn(IDP_POSTURE_STATES)
  postureState?: IdpPostureState;

  @IsOptional()
  @IsBoolean()
  userDisabled?: boolean;
}

export class CreateIdpPolicyMappingDto {
  @IsUUID('4')
  connectorId!: string;

  @IsUUID('4')
  realmId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  groupName!: string;

  @IsIn(IDP_MAPPING_TARGET_KINDS)
  targetKind!: IdpMappingTargetKind;

  @IsOptional()
  @IsString()
  @MaxLength(63)
  targetKey?: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsObject()
  specTemplate!: Record<string, unknown>;
}

export class UpdateIdpPolicyMappingDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsObject()
  specTemplate?: Record<string, unknown>;
}

export class UpdateIdpRealmSettingsDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(2160)
  credentialLifetimeHours?: number | null;

  @IsOptional()
  @IsBoolean()
  requireCompliantPostureOnRenew?: boolean;

  @IsOptional()
  @IsBoolean()
  workloadIdentityEnabled?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  workloadIssuerUrl?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  workloadAudience?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  workloadJwksUrl?: string | null;

  @AbsentOrSet()
  @IsArray()
  @ArrayMaxSize(32)
  @ArrayUnique()
  @IsString({ each: true })
  @Length(1, 64, { each: true })
  @Matches(TAINT, { each: true })
  workloadAllowedTaints?: string[];

  @IsOptional()
  @IsIn(['member', 'gateway', 'observer'])
  workloadDefaultRole?: 'member' | 'gateway' | 'observer';
}

export class WorkloadCommissionDto {
  @IsUUID('4')
  realmId!: string;

  @IsString()
  @Length(1, 64)
  @Matches(NAME)
  @trim()
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  description?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(32)
  @ArrayUnique()
  @IsString({ each: true })
  @Length(1, 64, { each: true })
  @Matches(TAINT, { each: true })
  taints?: string[];
}

export class WorkloadRenewDto {
  @IsUUID('4')
  realmId!: string;

  @IsUUID('4')
  nodeId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(512)
  secret!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  anchorId!: string;
}

export class CreateSiemForwarderDto {
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  name!: string;

  @IsIn(SIEM_FORWARDER_KINDS)
  kind!: SiemForwarderKind;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsString()
  @MaxLength(512)
  endpointUrl!: string;

  @IsOptional()
  @IsString()
  @MaxLength(4096)
  authToken?: string | null;

  @IsOptional()
  @IsBoolean()
  enrichIdentity?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @IsIn(SIEM_EVENT_TYPES, { each: true })
  eventTypes?: string[];
}

export class UpdateSiemForwarderDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  name?: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  endpointUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4096)
  authToken?: string | null;

  @IsOptional()
  @IsBoolean()
  enrichIdentity?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @IsIn(SIEM_EVENT_TYPES, { each: true })
  eventTypes?: string[];
}

export interface IdpConnectorView {
  id: string;
  name: string;
  kind: IdpConnectorKind;
  enabled: boolean;
  issuerUrl: string | null;
  tenantId: string | null;
  graphBaseUrl: string | null;
  jwksUrl: string | null;
  clientId: string | null;
  hasClientSecret: boolean;
  hasWebhookSecret: boolean;
  hasScimToken: boolean;
  failMode: IdpFailMode;
  autoQuarantineOnNonCompliant: boolean;
  autoBlockOnRevoke: boolean;
  autoRotateKeysOnRevoke: boolean;
  syncIntervalMinutes: number;
  lastSyncAt: string | null;
  lastSyncStatus: IdpSyncStatus;
  lastSyncError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface IdpIdentityLinkView {
  id: string;
  connectorId: string;
  realmId: string;
  nodeId: string;
  anchorId: string;
  externalUserId: string | null;
  upn: string | null;
  externalDeviceId: string | null;
  groups: string[];
  postureState: IdpPostureState;
  userDisabled: boolean;
  lastVerifiedAt: string | null;
  updatedAt: string;
}

export interface IdpPolicyMappingView {
  id: string;
  connectorId: string;
  realmId: string;
  groupName: string;
  targetKind: IdpMappingTargetKind;
  targetKey: string;
  enabled: boolean;
  specTemplate: Record<string, unknown>;
  lastCompiledAt: string | null;
  lastCompiledCount: number;
  updatedAt: string;
}

export interface IdpRealmSettingsView {
  realmId: string;
  credentialLifetimeHours: number | null;
  requireCompliantPostureOnRenew: boolean;
  workloadIdentityEnabled: boolean;
  workloadIssuerUrl: string | null;
  workloadAudience: string | null;
  workloadJwksUrl: string | null;
  workloadAllowedTaints: string[];
  workloadDefaultRole: 'member' | 'gateway' | 'observer';
  updatedAt: string | null;
}

export interface SiemForwarderView {
  id: string;
  name: string;
  kind: SiemForwarderKind;
  enabled: boolean;
  endpointUrl: string;
  hasAuthToken: boolean;
  enrichIdentity: boolean;
  eventTypes: string[];
  lastExportAt: string | null;
  lastExportStatus: IdpSyncStatus;
  lastExportError: string | null;
  lastExportCount: number;
  createdAt: string;
  updatedAt: string;
}

export function toIdpConnectorView(row: IdpConnectorRow): IdpConnectorView {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    enabled: row.enabled,
    issuerUrl: row.issuerUrl,
    tenantId: row.tenantId,
    graphBaseUrl: row.graphBaseUrl,
    jwksUrl: row.jwksUrl,
    clientId: row.clientId,
    hasClientSecret: Boolean(row.sealedClientSecret),
    hasWebhookSecret: Boolean(row.sealedWebhookSecret),
    hasScimToken: Boolean(row.sealedScimToken),
    failMode: row.failMode,
    autoQuarantineOnNonCompliant: row.autoQuarantineOnNonCompliant,
    autoBlockOnRevoke: row.autoBlockOnRevoke,
    autoRotateKeysOnRevoke: row.autoRotateKeysOnRevoke,
    syncIntervalMinutes: row.syncIntervalMinutes,
    lastSyncAt: row.lastSyncAt ? row.lastSyncAt.toISOString() : null,
    lastSyncStatus: row.lastSyncStatus,
    lastSyncError: row.lastSyncError,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toIdpIdentityLinkView(
  row: IdpIdentityLinkRow,
): IdpIdentityLinkView {
  return {
    id: row.id,
    connectorId: row.connectorId,
    realmId: row.realmId,
    nodeId: row.nodeId,
    anchorId: row.anchorId,
    externalUserId: row.externalUserId,
    upn: row.upn,
    externalDeviceId: row.externalDeviceId,
    groups: Array.isArray(row.groups) ? row.groups : [],
    postureState: row.postureState,
    userDisabled: row.userDisabled,
    lastVerifiedAt: row.lastVerifiedAt
      ? row.lastVerifiedAt.toISOString()
      : null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toIdpPolicyMappingView(
  row: IdpPolicyMappingRow,
): IdpPolicyMappingView {
  return {
    id: row.id,
    connectorId: row.connectorId,
    realmId: row.realmId,
    groupName: row.groupName,
    targetKind: row.targetKind,
    targetKey: row.targetKey,
    enabled: row.enabled,
    specTemplate: row.specTemplate,
    lastCompiledAt: row.lastCompiledAt
      ? row.lastCompiledAt.toISOString()
      : null,
    lastCompiledCount: row.lastCompiledCount,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toIdpRealmSettingsView(
  realmId: string,
  row: IdpRealmSettingsRow | null,
): IdpRealmSettingsView {
  return {
    realmId,
    credentialLifetimeHours: row?.credentialLifetimeHours ?? null,
    requireCompliantPostureOnRenew:
      row?.requireCompliantPostureOnRenew ?? false,
    workloadIdentityEnabled: row?.workloadIdentityEnabled ?? false,
    workloadIssuerUrl: row?.workloadIssuerUrl ?? null,
    workloadAudience: row?.workloadAudience ?? null,
    workloadJwksUrl: row?.workloadJwksUrl ?? null,
    workloadAllowedTaints: row?.workloadAllowedTaints ?? [],
    workloadDefaultRole: row?.workloadDefaultRole ?? 'member',
    updatedAt: row?.updatedAt ? row.updatedAt.toISOString() : null,
  };
}

export function toSiemForwarderView(row: SiemForwarderRow): SiemForwarderView {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    enabled: row.enabled,
    endpointUrl: row.endpointUrl,
    hasAuthToken: Boolean(row.sealedAuthToken),
    enrichIdentity: row.enrichIdentity,
    eventTypes: Array.isArray(row.eventTypes) ? row.eventTypes : [],
    lastExportAt: row.lastExportAt ? row.lastExportAt.toISOString() : null,
    lastExportStatus: row.lastExportStatus,
    lastExportError: row.lastExportError,
    lastExportCount: row.lastExportCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
