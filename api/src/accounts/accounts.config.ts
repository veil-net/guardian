import { readFileSync } from 'node:fs';

import { registerAs } from '@nestjs/config';

/**
 * How the API reaches Keycloak's admin API for account management.
 *
 * **Absent is a supported state.** A deployment set up before account
 * management has no `guardian-accounts` secret until `./setup.sh` runs again,
 * and the API e2e harness never mounts one; the accounts routes then answer 503
 * naming the fix, and everything else runs as it did.
 */
export interface AccountsConfig {
  /** Keycloak's base, `https://keycloak:8443/auth`: the internal network. */
  keycloakUrl: string | null;

  /** The realm people sign in to. Always `guardian`; named so it is said once. */
  realm: string;

  clientId: string;
  clientSecret: string | null;

  /**
   * Who holds the accounts. Brokered: the agency IdP, whose groups grant the
   * roles at every sign-in -- so guardian creates, re-roles and deletes nobody
   * there.
   */
  mode: 'standalone' | 'brokered';
}

export const ACCOUNTS_CONFIG = 'accounts';

export function loadAccountsConfig(
  env: NodeJS.ProcessEnv = process.env,
): AccountsConfig {
  const mode = env.GUARDIAN_MODE ?? 'standalone';
  if (mode !== 'standalone' && mode !== 'brokered') {
    throw new Error(
      `GUARDIAN_MODE is ${mode}, and wants standalone or brokered`,
    );
  }

  const path = env.KEYCLOAK_ACCOUNTS_CLIENT_SECRET_FILE;
  let clientSecret: string | null = null;
  if (path) {
    try {
      clientSecret = readFileSync(path, 'utf8').trim() || null;
    } catch (cause) {
      throw new Error(
        `KEYCLOAK_ACCOUNTS_CLIENT_SECRET_FILE points at ${path}, which is unreadable`,
        { cause },
      );
    }
  }

  return {
    keycloakUrl: (env.KEYCLOAK_INTERNAL_URL ?? '').replace(/\/+$/, '') || null,
    realm: 'guardian',
    clientId: env.KEYCLOAK_ACCOUNTS_CLIENT_ID ?? 'guardian-accounts',
    clientSecret,
    mode,
  };
}

export default registerAs(ACCOUNTS_CONFIG, () => loadAccountsConfig());
