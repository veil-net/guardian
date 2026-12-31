import {
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';

import type { ResourceCatalogueView } from '../auth/permissions';
import {
  SERVICE_ACCOUNT_SCOPES,
  type ServiceAccountScope,
} from '../auth/roles';
import { AbsentOrSet, SLUG_ID, trim, trimLower } from '../common/dto';
import type {
  ServiceAccountEventRow,
  ServiceAccountRealmScope,
  ServiceAccountRow,
} from '../database/schema';

/** What a service account is made with: an owner's nodes bound a person's agent alone, which guardian makes. */
const REALM_SCOPES: readonly ServiceAccountRealmScope[] = [
  'all',
  'specific',
  'own-created',
];

/** What a change may set: a person's agent may be bounded to its owner's nodes (`ServiceAccountsService` refuses it for any other). */
const CHANGED_REALM_SCOPES: readonly ServiceAccountRealmScope[] = [
  ...REALM_SCOPES,
  'owned-nodes',
];

export class CreateServiceAccountDto {
  @IsString()
  @trimLower()
  @Matches(SLUG_ID, {
    message:
      'name must be 2 to 63 lowercase letters, digits, ".", "_" or "-", starting with a letter or digit',
  })
  name!: string;

  @IsOptional()
  @IsString()
  @trim()
  @Length(0, 240)
  description?: string;

  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn(SERVICE_ACCOUNT_SCOPES, { each: true })
  scopes!: ServiceAccountScope[];

  @IsIn(REALM_SCOPES)
  realmScope!: ServiceAccountRealmScope;

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsUUID('4', { each: true })
  realmIds?: string[];

  /** Mandatory bounded lifetime (1–365 days). */
  @IsInt()
  @Min(1)
  @Max(365)
  expiresInDays!: number;
}

export class UpdateServiceAccountDto {
  @AbsentOrSet()
  @IsString()
  @trim()
  @Length(0, 240)
  description?: string;

  @AbsentOrSet()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn(SERVICE_ACCOUNT_SCOPES, { each: true })
  scopes?: ServiceAccountScope[];

  @AbsentOrSet()
  @IsIn(CHANGED_REALM_SCOPES)
  realmScope?: ServiceAccountRealmScope;

  @AbsentOrSet()
  @IsArray()
  @ArrayUnique()
  @IsUUID('4', { each: true })
  realmIds?: string[];

  @AbsentOrSet()
  @IsBoolean()
  enabled?: boolean;

  @AbsentOrSet()
  @IsInt()
  @Min(1)
  @Max(365)
  expiresInDays?: number;
}

export interface ServiceAccountView {
  id: string;
  name: string;
  description: string;
  clientId: string;
  subject: string;
  scopes: ServiceAccountScope[];
  realmScope: ServiceAccountRealmScope;
  realmIds: string[];
  enabled: boolean;
  expired: boolean;
  revoked: boolean;
  expiresAt: string;
  lastUsedAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  revokedBy: string | null;
  revokedAt: string | null;
}

export interface ServiceAccountsListView {
  mcpUrl: string;
  tokenUrl: string;
  availableScopes: readonly ServiceAccountScope[];
  catalogue: ResourceCatalogueView[];
  serviceAccounts: ServiceAccountView[];
}

export interface CreatedServiceAccountView {
  serviceAccount: ServiceAccountView;
  /** Shown once. Never stored or logged by Guardian. */
  clientSecret: string;
  mcpUrl: string;
  tokenUrl: string;
}

export interface RotatedServiceAccountView {
  id: string;
  clientId: string;
  /** Shown once. Never stored or logged by Guardian. */
  clientSecret: string;
}

export interface ServiceAccountEventView {
  id: string;
  at: string;
  actor: string;
  serviceAccountId: string | null;
  clientId: string;
  name: string;
  action: ServiceAccountEventRow['action'];
  outcome: ServiceAccountEventRow['outcome'];
  detail: Record<string, unknown> | null;
  error: string | null;
  sourceAddr: string | null;
}

export function toServiceAccountView(
  row: ServiceAccountRow,
  realmIds: string[],
  now = Date.now(),
): ServiceAccountView {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    clientId: row.clientId,
    subject: row.subject,
    scopes: row.scopes as ServiceAccountScope[],
    realmScope: row.realmScope,
    realmIds,
    enabled: row.enabled,
    expired: row.expiresAt.getTime() <= now,
    revoked: row.revokedAt !== null,
    expiresAt: row.expiresAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    createdBy: row.createdByUsername ?? row.createdBySubject,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    revokedBy: row.revokedByUsername ?? row.revokedBySubject ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

export function toServiceAccountEventView(
  row: ServiceAccountEventRow,
): ServiceAccountEventView {
  return {
    id: row.id,
    at: row.at.toISOString(),
    actor: row.actorUsername ?? row.actorSubject,
    serviceAccountId: row.serviceAccountId,
    clientId: row.clientId,
    name: row.name,
    action: row.action,
    outcome: row.outcome,
    detail: row.detail ?? null,
    error: row.error ?? null,
    sourceAddr: row.sourceAddr ?? null,
  };
}
