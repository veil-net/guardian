import { registerAs } from '@nestjs/config';

import { keycloakInternalUrl } from '../common/keycloak';
import { readOptionalFile } from '../config/guardian.config';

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
}

export const AUDIT_CONFIG = 'audit';

export function loadAuditConfig(
  env: NodeJS.ProcessEnv = process.env,
): AuditConfig {
  return {
    keycloakUrl: keycloakInternalUrl(env),
    realm: 'guardian',
    clientId: env.KEYCLOAK_AUDIT_CLIENT_ID ?? 'guardian-audit',
    clientSecret: readOptionalFile(env, 'KEYCLOAK_AUDIT_CLIENT_SECRET_FILE'),
  };
}

export default registerAs(AUDIT_CONFIG, () => loadAuditConfig());
