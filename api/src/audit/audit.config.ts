import { registerAs } from '@nestjs/config';

import {
  keycloakClientConfig,
  type KeycloakClientConfig,
} from '../common/keycloak';

/**
 * How the API reads Keycloak's own records of the guardian realm.
 *
 * **Absent is a supported state,** as for account management: with no
 * `guardian-audit` secret mounted the audit routes answer 503 naming the fix,
 * and everything else runs as it does.
 */
export type AuditConfig = KeycloakClientConfig;

export const AUDIT_CONFIG = 'audit';

export function loadAuditConfig(
  env: NodeJS.ProcessEnv = process.env,
): AuditConfig {
  return keycloakClientConfig(
    env,
    'KEYCLOAK_AUDIT_CLIENT_ID',
    'guardian-audit',
    'KEYCLOAK_AUDIT_CLIENT_SECRET_FILE',
  );
}

export default registerAs(AUDIT_CONFIG, () => loadAuditConfig());
