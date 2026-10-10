import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadAccountsConfig } from './accounts.config';

describe('loadAccountsConfig', () => {
  it('runs without account management, which answers 503 rather than failing boot', () => {
    expect(loadAccountsConfig({})).toEqual({
      keycloakUrl: null,
      realm: 'guardian',
      clientId: 'guardian-accounts',
      clientSecret: null,
      mode: 'standalone',
    });
  });

  it('reads the client secret from its file, and Keycloak’s base without a trailing slash', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'accounts-')), 'secret');
    writeFileSync(path, 'the-secret\n');

    expect(
      loadAccountsConfig({
        GUARDIAN_MODE: 'brokered',
        KEYCLOAK_INTERNAL_URL: 'https://keycloak:8443/auth/',
        KEYCLOAK_ACCOUNTS_CLIENT_SECRET_FILE: path,
      }),
    ).toMatchObject({
      keycloakUrl: 'https://keycloak:8443/auth',
      clientSecret: 'the-secret',
      mode: 'brokered',
    });
  });

  it('refuses a secret path it cannot read, and a mode it does not know', () => {
    expect(() =>
      loadAccountsConfig({
        KEYCLOAK_ACCOUNTS_CLIENT_SECRET_FILE: '/nonexistent/x',
      }),
    ).toThrow(/unreadable/);
    expect(() => loadAccountsConfig({ GUARDIAN_MODE: 'federated' })).toThrow(
      /standalone or brokered/,
    );
  });
});
