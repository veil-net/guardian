import { IsOptional, IsUUID, Matches } from 'class-validator';

import { RangeQueryDto } from '../common/paging';
import type { KeycloakEventRow } from '../database/schema';
import type { KeycloakSyncState } from './keycloak-events.service';

/** `?from&to&limit&cursor`, and optionally one of Keycloak's event types and one person. */
export class SignInQueryDto extends RangeQueryDto {
  /** `LOGIN`, `LOGIN_ERROR`, `LOGOUT`, …: Keycloak's own names. */
  @IsOptional()
  @Matches(/^[A-Z_]{1,40}$/)
  type?: string;

  /** One person's alone: a Keycloak `sub`, a UUID, as `GET /accounts` lists it. */
  @IsOptional()
  @IsUUID()
  user?: string;
}

/** A sign-in, a failure, a logout: one of Keycloak's events. */
export interface SignInView {
  id: string;
  at: string;
  type: string;
  /** As Keycloak recorded it, or the latest it recorded for the person. */
  username: string | null;
  userId: string | null;
  client: string | null;
  ipAddress: string | null;
  error: string | null;
  details: Record<string, string>;
}

/** A change made through Keycloak's admin API, here or in its own console. */
export interface KeycloakChangeView {
  id: string;
  at: string;
  operation: string;
  resourceType: string | null;
  resourcePath: string | null;
  /** Who made it, by the username Keycloak last recorded for them. */
  actor: string | null;
  actorId: string | null;
  ipAddress: string | null;
  error: string | null;
}

/** How far Keycloak's records reach here, and how the last read went. */
export interface KeycloakRecordsView extends KeycloakSyncState {
  configured: boolean;
  signIns: { oldest: string | null; newest: string | null };
  changes: { oldest: string | null; newest: string | null };
}

export type NamedKeycloakEvent = KeycloakEventRow & { name: string | null };

export function toSignInView(row: NamedKeycloakEvent): SignInView {
  return {
    id: row.id,
    at: row.at.toISOString(),
    type: row.type,
    username: row.username ?? row.name,
    userId: row.userSubject,
    client: row.clientId,
    ipAddress: row.ipAddress,
    error: row.error,
    details: row.details,
  };
}

export function toKeycloakChangeView(
  row: NamedKeycloakEvent,
): KeycloakChangeView {
  return {
    id: row.id,
    at: row.at.toISOString(),
    operation: row.type,
    resourceType: row.resourceType,
    resourcePath: row.resourcePath,
    actor: row.name,
    actorId: row.userSubject,
    ipAddress: row.ipAddress,
    error: row.error,
  };
}
