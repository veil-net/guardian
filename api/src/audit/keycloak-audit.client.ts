import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { KeycloakServiceClient } from '../common/keycloak';
import { AUDIT_CONFIG, type AuditConfig } from './audit.config';

/** A sign-in, a failure, a logout: one of Keycloak's events, as it answers them. */
export interface KeycloakUserEvent {
  id: string;
  time: number;
  type: string;
  clientId?: string;
  userId?: string;
  sessionId?: string;
  ipAddress?: string;
  error?: string;
  details?: Record<string, string>;
}

/** A change made through Keycloak's admin API, as it answers them. */
export interface KeycloakAdminEvent {
  id: string;
  time: number;
  operationType: string;
  resourceType?: string;
  resourcePath?: string;
  error?: string;
  details?: Record<string, string>;
  authDetails?: {
    realmId?: string;
    clientId?: string;
    userId?: string;
    ipAddress?: string;
  };
}

/** Where a read of one of Keycloak's records starts, and how much it takes. */
export interface EventWindow {
  /** From this instant, inclusive, in epoch milliseconds. */
  from?: number;
  first: number;
  max: number;
}

/**
 * Keycloak's records of the guardian realm, as the `guardian-audit` service
 * account: realm-management `view-events` and nothing else, so it can read
 * both records and change nothing at all (keycloak/realms/*.json, kept so by
 * setup.sh). Oldest first, so a read carries on from where the last one ended.
 */
@Injectable()
export class KeycloakAudit extends KeycloakServiceClient {
  constructor(config: ConfigService) {
    const audit = config.getOrThrow<AuditConfig>(AUDIT_CONFIG);
    super({
      keycloakUrl: audit.keycloakUrl,
      realm: audit.realm,
      clientId: audit.clientId,
      clientSecret: audit.clientSecret,
      purpose: "Access to Keycloak's sign-in and change records",
      docs: 'docs/identity.md#keycloaks-own-records',
      grants:
        'its service account to the view-events role only and its client ' +
        'to the kc-admin-api scope',
      notFound: 'Keycloak record not found.',
      conflict: 'Keycloak rejected the read.',
    });
  }

  userEvents(window: EventWindow): Promise<KeycloakUserEvent[]> {
    return this.call('GET', `/events?${query(window)}`);
  }

  adminEvents(window: EventWindow): Promise<KeycloakAdminEvent[]> {
    return this.call('GET', `/admin-events?${query(window)}`);
  }
}

function query({ from, first, max }: EventWindow): string {
  const q = new URLSearchParams({
    direction: 'asc',
    first: String(first),
    max: String(max),
  });
  if (from !== undefined) q.set('dateFrom', String(from));
  return q.toString();
}
