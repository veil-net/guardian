import { registerAs } from '@nestjs/config';

import {
  keycloakClientConfig,
  type KeycloakClientConfig,
} from '../common/keycloak';

/**
 * How the API reaches Keycloak's admin API for managing `guardian-sa-*`
 * confidential `client_credentials` clients.
 *
 * Absent is a supported state (e.g. unit/e2e harnesses without Keycloak): the
 * service-accounts write routes then answer 503 naming the fix, while the rest
 * of the API runs normally.
 */
export type ServiceAccountsConfig = KeycloakClientConfig;

export const SERVICE_ACCOUNTS_CONFIG = 'serviceAccounts';

export function loadServiceAccountsConfig(
  env: NodeJS.ProcessEnv = process.env,
): ServiceAccountsConfig {
  return keycloakClientConfig(
    env,
    'KEYCLOAK_SERVICE_ACCOUNTS_CLIENT_ID',
    'guardian-service-accounts',
    'KEYCLOAK_SERVICE_ACCOUNTS_CLIENT_SECRET_FILE',
  );
}

export default registerAs(SERVICE_ACCOUNTS_CONFIG, () =>
  loadServiceAccountsConfig(),
);
