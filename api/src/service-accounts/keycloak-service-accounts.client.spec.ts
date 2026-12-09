import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  assertServiceAccountClientId,
  KeycloakServiceAccountsClient,
} from './keycloak-service-accounts.client';

describe('KeycloakServiceAccountsClient', () => {
  const originalFetch = global.fetch;

  function makeClient() {
    const config = new ConfigService({
      serviceAccounts: {
        keycloakUrl: 'https://keycloak:8443/auth',
        realm: 'guardian',
        clientId: 'guardian-service-accounts',
        clientSecret: 'super-secret',
      },
    });
    return new KeycloakServiceAccountsClient(config);
  }

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('refuses non-prefixed system client IDs before contacting Keycloak', async () => {
    const fetchSpy = jest.fn();
    global.fetch = fetchSpy;
    const client = makeClient();

    expect(() => assertServiceAccountClientId('guardian-app')).toThrow(
      BadRequestException,
    );
    await expect(
      client.rotateSecret('guardian-accounts', 'uuid-1'),
    ).rejects.toThrow(BadRequestException);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses mutation when fetched Keycloak clientId disagrees with expected clientId', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ access_token: 'kc-tok', expires_in: 300 }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: 'uuid-1',
            clientId: 'guardian-sa-other',
            enabled: true,
          }),
          { status: 200 },
        ),
      );

    const client = makeClient();
    await expect(
      client.setEnabled('guardian-sa-expected', 'uuid-1', false),
    ).rejects.toThrow(ConflictException);
  });

  it('maps malformed Keycloak token JSON to 503 ServiceUnavailableException', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(
        new Response('<html>502 gateway</html>', { status: 200 }),
      );

    const client = makeClient();
    await expect(
      client.deleteServiceAccountClient('guardian-sa-bot', 'uuid-1'),
    ).rejects.toThrow(ServiceUnavailableException);
  });
});
