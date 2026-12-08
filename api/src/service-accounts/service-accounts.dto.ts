import { Transform } from 'class-transformer';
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

import {
  SERVICE_ACCOUNT_SCOPES,
  type ServiceAccountScope,
} from '../auth/roles';
import { trim } from '../common/dto';
import type {
  ServiceAccountEventRow,
  ServiceAccountRealmScope,
  ServiceAccountRow,
} from '../database/schema';

const NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{1,62}$/;
const REALM_SCOPES: readonly ServiceAccountRealmScope[] = [
  'all',
  'specific',
  'own-created',
];

const trimLower = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  );

export class CreateServiceAccountDto {
  @IsString()
  @trimLower()
  @Matches(NAME_PATTERN, {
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
  @IsOptional()
  @IsString()
  @trim()
  @Length(0, 240)
  description?: string;

  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn(SERVICE_ACCOUNT_SCOPES, { each: true })
  scopes?: ServiceAccountScope[];

  @IsOptional()
  @IsIn(REALM_SCOPES)
  realmScope?: ServiceAccountRealmScope;

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsUUID('4', { each: true })
  realmIds?: string[];

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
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
