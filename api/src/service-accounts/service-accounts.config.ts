import { registerAs } from '@nestjs/config';

import { keycloakInternalUrl } from '../common/keycloak';
import { readOptionalFile } from '../config/guardian.config';

/**
 * How the API reaches Keycloak's admin API for managing `guardian-sa-*`
 * confidential `client_credentials` clients.
 *
 * Absent is a supported state (e.g. unit/e2e harnesses without Keycloak): the
 * service-accounts write routes then answer 503 naming the fix, while the rest
 * of the API runs normally.
 */
export interface ServiceAccountsConfig {
  keycloakUrl: string | null;
  realm: string;
  clientId: string;
  clientSecret: string | null;
}

export const SERVICE_ACCOUNTS_CONFIG = 'serviceAccounts';

export function loadServiceAccountsConfig(
  env: NodeJS.ProcessEnv = process.env,
): ServiceAccountsConfig {
  return {
    keycloakUrl: keycloakInternalUrl(env),
    realm: 'guardian',
    clientId:
      env.KEYCLOAK_SERVICE_ACCOUNTS_CLIENT_ID ?? 'guardian-service-accounts',
    clientSecret: readOptionalFile(
      env,
      'KEYCLOAK_SERVICE_ACCOUNTS_CLIENT_SECRET_FILE',
    ),
  };
}

export default registerAs(SERVICE_ACCOUNTS_CONFIG, () =>
  loadServiceAccountsConfig(),
);
