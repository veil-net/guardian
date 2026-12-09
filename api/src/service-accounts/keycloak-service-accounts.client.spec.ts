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

  it('creates dynamic clients using basic and guardian-sa-tokens scopes with no inline protocolMappers or client scope-mappings call', async () => {
    const fetchMock = jest
      .fn()
      // 1. Token exchange for guardian-service-accounts
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ access_token: 'kc-tok', expires_in: 300 }),
          { status: 200 },
        ),
      )
      // 2. GET /client-scopes pre-check
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            { id: 'scope-basic', name: 'basic' },
            { id: 'scope-sa', name: 'guardian-sa-tokens' },
          ]),
          { status: 200 },
        ),
      )
      // 3. POST /clients
      .mockResolvedValueOnce(
        new Response(null, {
          status: 201,
          headers: {
            location:
              'https://keycloak:8443/auth/admin/realms/guardian/clients/kc-uuid-1',
          },
        }),
      )
      // 4. GET /clients/:id/service-account-user
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'sa-user-1' }), { status: 200 }),
      )
      // 5. GET /users/:id/role-mappings/realm/available
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([{ id: 'role-sa', name: 'guardian-service-account' }]),
          { status: 200 },
        ),
      )
      // 6. POST /users/:id/role-mappings/realm
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      // 7. GET /clients/:id/client-secret
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ value: 'generated-secret' }), {
          status: 200,
        }),
      );
    global.fetch = fetchMock;

    const client = makeClient();
    const created = await client.createServiceAccountClient(
      'guardian-sa-analyst',
      'analyst',
      'SOC analyst',
    );

    expect(created).toEqual({
      clientId: 'guardian-sa-analyst',
      keycloakClientUuid: 'kc-uuid-1',
      subject: 'sa-user-1',
      clientSecret: 'generated-secret',
    });

    const calls = fetchMock.mock.calls.map(([url, init]) => ({
      url: String(url),
      method: (init as RequestInit | undefined)?.method ?? 'GET',
      body: (init as RequestInit | undefined)?.body,
    }));

    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      'POST /auth/realms/guardian/protocol/openid-connect/token',
      'GET /auth/admin/realms/guardian/client-scopes',
      'POST /auth/admin/realms/guardian/clients',
      'GET /auth/admin/realms/guardian/clients/kc-uuid-1/service-account-user',
      'GET /auth/admin/realms/guardian/users/sa-user-1/role-mappings/realm/available',
      'POST /auth/admin/realms/guardian/users/sa-user-1/role-mappings/realm',
      'GET /auth/admin/realms/guardian/clients/kc-uuid-1/client-secret',
    ]);

    expect(typeof calls[2].body).toBe('string');
    const createPayload = JSON.parse(calls[2].body as string) as Record<
      string,
      unknown
    >;
    expect(createPayload.protocolMappers).toBeUndefined();
    expect(createPayload.defaultClientScopes).toEqual([
      'basic',
      'guardian-sa-tokens',
    ]);
    expect(createPayload.optionalClientScopes).toEqual([]);
    expect(createPayload.fullScopeAllowed).toBe(false);
  });

  it('fails closed with 503 before creating a client when guardian-sa-tokens scope is absent', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ access_token: 'kc-tok', expires_in: 300 }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            { id: 'scope-basic', name: 'basic' },
            { id: 'scope-admin', name: 'kc-admin-api' },
          ]),
          { status: 200 },
        ),
      );
    global.fetch = fetchMock;

    const client = makeClient();
    const err = await client
      .createServiceAccountClient(
        'guardian-sa-analyst',
        'analyst',
        'SOC analyst',
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect((err as Error).message).toMatch(/guardian-sa-tokens/);

    // Must never POST /clients when the scope is missing (Keycloak silently ignores unknown scope names).
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('fails closed with 503 before creating a client when basic scope is absent', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ access_token: 'kc-tok', expires_in: 300 }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([{ id: 'scope-sa', name: 'guardian-sa-tokens' }]),
          { status: 200 },
        ),
      );
    global.fetch = fetchMock;

    const client = makeClient();
    const err = await client
      .createServiceAccountClient(
        'guardian-sa-analyst',
        'analyst',
        'SOC analyst',
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect((err as Error).message).toMatch(/basic/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('fails closed with 503 when Keycloak returns a non-array client-scopes payload', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ access_token: 'kc-tok', expires_in: 300 }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 200 }));
    global.fetch = fetchMock;

    const client = makeClient();
    await expect(
      client.createServiceAccountClient(
        'guardian-sa-analyst',
        'analyst',
        'SOC analyst',
      ),
    ).rejects.toThrow(ServiceUnavailableException);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
