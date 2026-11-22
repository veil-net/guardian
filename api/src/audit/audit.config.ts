import { readFileSync } from 'node:fs';

import { registerAs } from '@nestjs/config';

/**
 * How the API reads Keycloak's own records of the guardian realm.
 *
 * **Absent is a supported state,** as for account management: with no
 * `guardian-audit` secret mounted the audit routes answer 503 naming the fix,
 * and everything else runs as it does.
 */
export interface AuditConfig {
  /** Keycloak's base, `https://keycloak:8443/auth`: the internal network. */
  keycloakUrl: string | null;
  /** Always `guardian`; Keycloak's master realm is not read (docs/compliance.md). */
  realm: string;
  clientId: string;
  clientSecret: string | null;
  /** How often Keycloak's records are read into guardian's. */
  syncIntervalMs: number;
}

export const AUDIT_CONFIG = 'audit';

/** Five minutes: well inside Keycloak's own expiry, and light on it. */
const DEFAULT_SYNC_SECONDS = 300;

export function loadAuditConfig(
  env: NodeJS.ProcessEnv = process.env,
): AuditConfig {
  const path = env.KEYCLOAK_AUDIT_CLIENT_SECRET_FILE;
  let clientSecret: string | null = null;
  if (path) {
    try {
      clientSecret = readFileSync(path, 'utf8').trim() || null;
    } catch (cause) {
      throw new Error(
        `KEYCLOAK_AUDIT_CLIENT_SECRET_FILE points at ${path}, which is unreadable`,
        { cause },
      );
    }
  }

  const raw = env.AUDIT_SYNC_INTERVAL_SECONDS ?? String(DEFAULT_SYNC_SECONDS);
  const seconds = Number(raw);
  if (!Number.isInteger(seconds) || seconds < 30 || seconds > 86_400) {
    throw new Error(
      `AUDIT_SYNC_INTERVAL_SECONDS is ${raw}, and wants a whole number of seconds from 30 to 86400`,
    );
  }

  return {
    keycloakUrl: (env.KEYCLOAK_INTERNAL_URL ?? '').replace(/\/+$/, '') || null,
    realm: 'guardian',
    clientId: env.KEYCLOAK_AUDIT_CLIENT_ID ?? 'guardian-audit',
    clientSecret,
    syncIntervalMs: seconds * 1000,
  };
}

export default registerAs(AUDIT_CONFIG, () => loadAuditConfig());
