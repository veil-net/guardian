import {
  ForbiddenException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  GuardianApiClient,
  GuardianApiError,
} from '../guardian/guardian-api.client';
import { McpAuthService, decodeBasic } from './mcp-auth.service';

describe('McpAuthService', () => {
  const config = {
    apiInternalUrl: 'http://api:3001',
    publicUrl: 'https://guardian.example.gov',
    keycloakTokenUrl:
      'https://keycloak:8443/auth/realms/guardian/protocol/openid-connect/token',
    requestTimeoutMs: 5_000,
  };

  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  const makeService = () => {
    const api = {
      get: jest.fn(),
    } as unknown as GuardianApiClient;
    return {
      api: api as unknown as { get: jest.Mock },
      service: new McpAuthService(config, api),
    };
  };

  it('rejects missing or malformed Authorization headers', async () => {
    const { service } = makeService();
    await expect(service.authenticate(undefined)).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(service.authenticate('Token abc')).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(service.authenticate('Bearer   ')).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('authenticates a Bearer service account JWT and forwards X-Forwarded-For', async () => {
    const { service, api } = makeService();
    api.get.mockResolvedValue({
      subject: 'sub-sa-1',
      username: 'service-account-guardian-sa-soc',
      kind: 'service',
      clientId: 'guardian-sa-soc',
      serviceAccountId: '00000000-0000-4000-8000-000000000001',
      scopes: ['realms:read', 'telemetry:read'],
      realmScope: 'all',
    });

    const caller = await service.authenticate(
      'Bearer jwt-token-1',
      '198.51.100.4',
    );
    expect(api.get).toHaveBeenCalledWith('/auth/me', {
      accessToken: 'jwt-token-1',
      sourceAddr: '198.51.100.4',
    });
    expect(caller.clientId).toBe('guardian-sa-soc');
    expect([...caller.scopes]).toEqual(['realms:read', 'telemetry:read']);
    expect(caller.realmScope).toBe('all');
  });

  it('prefers resolved permissions from /auth/me when present', async () => {
    const { service, api } = makeService();
    api.get.mockResolvedValue({
      subject: 'sub-sa-w',
      username: 'service-account-guardian-sa-w',
      kind: 'service',
      clientId: 'guardian-sa-w',
      serviceAccountId: '00000000-0000-4000-8000-000000000009',
      scopes: ['realms:write'],
      permissions: ['realms:read', 'realms:write'],
      realmScope: 'all',
    });

    const caller = await service.authenticate('Bearer jwt-token-w');
    expect([...caller.scopes]).toEqual(['realms:read', 'realms:write']);
  });

  it('rejects human JWTs on MCP with 403 Forbidden', async () => {
    const { service, api } = makeService();
    api.get.mockResolvedValue({
      subject: 'sub-human',
      username: 'alice',
      kind: 'human',
      roles: ['guardian-admin'],
    });

    await expect(service.authenticate('Bearer human-jwt')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('exchanges Basic client_id:client_secret via Keycloak, caches, and retries once on 401', async () => {
    const { service, api } = makeService();
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ access_token: 'kc-token-1', expires_in: 300 }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ access_token: 'kc-token-2', expires_in: 300 }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    global.fetch = fetchMock as typeof fetch;

    const me = {
      subject: 'sub-sa-2',
      username: 'service-account-guardian-sa-edu',
      kind: 'service',
      clientId: 'guardian-sa-edu',
      serviceAccountId: '00000000-0000-4000-8000-000000000002',
      scopes: ['realms:write', 'realm-members:write'],
      permissions: [
        'realms:read',
        'realms:write',
        'realm-members:read',
        'realm-members:write',
      ],
      realmScope: 'own-created',
    };

    const basic = `Basic ${Buffer.from('guardian-sa-edu:super-secret').toString('base64')}`;

    // 1st call: exchanges token with Keycloak
    api.get.mockResolvedValueOnce(me);
    const first = await service.authenticate(basic, '203.0.113.10');
    expect(first.accessToken).toBe('kc-token-1');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 2nd call: hits cache (no second Keycloak call)
    api.get.mockResolvedValueOnce(me);
    const second = await service.authenticate(basic, '203.0.113.10');
    expect(second.accessToken).toBe('kc-token-1');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 3rd call: cached token rejected with 401 → evicts cache & exchanges fresh token
    api.get
      .mockRejectedValueOnce(new GuardianApiError(401, 'Token expired'))
      .mockResolvedValueOnce(me);
    const third = await service.authenticate(basic, '203.0.113.10');
    expect(third.accessToken).toBe('kc-token-2');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstCallInit = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(firstCallInit[1].headers).toEqual(
      expect.objectContaining({
        'X-Forwarded-For': '203.0.113.10',
      }),
    );
  });

  it('gives an AI client a token of its own from Keycloak each time, with the seconds Keycloak gave it', async () => {
    const { service, api } = makeService();
    const issued = (token: string) =>
      new Response(JSON.stringify({ access_token: token, expires_in: 300 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(issued('kc-basic'))
      .mockResolvedValueOnce(issued('kc-token-1'))
      .mockResolvedValueOnce(issued('kc-token-2'));
    global.fetch = fetchMock as typeof fetch;
    // A Basic caller with the same id and secret fills the cache first.
    api.get.mockResolvedValue({
      subject: 'sub',
      kind: 'service',
      clientId: 'guardian-sa-agent',
      serviceAccountId: '00000000-0000-4000-8000-000000000009',
      scopes: [],
    });
    await service.authenticate(
      `Basic ${Buffer.from('guardian-sa-agent:secret').toString('base64')}`,
    );
    const first = await service.clientToken('guardian-sa-agent', 'secret');
    // Never the cached token: Keycloak is asked, so a rotated secret is
    // refused at once and the client is told the token's whole life.
    expect(first).toEqual({ accessToken: 'kc-token-1', expiresIn: 300 });
    const again = await service.clientToken('guardian-sa-agent', 'secret');
    expect(again.accessToken).toBe('kc-token-2');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    // The secret the Basic caller cached, once Keycloak stops taking it.
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 401 }));
    await expect(
      service.clientToken('guardian-sa-agent', 'secret'),
    ).rejects.toThrow(UnauthorizedException);
    await expect(service.clientToken('someone-else', 'secret')).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('passes on the seconds Keycloak gave, whole, and 300 when it gave none that make sense', async () => {
    const { service } = makeService();
    const issued = (expiresIn: unknown) =>
      new Response(
        JSON.stringify({ access_token: 'kc', expires_in: expiresIn }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    for (const [given, told] of [
      [299.7, 299],
      [0, 300],
      [-5, 300],
      ['120', 300],
    ] as const) {
      global.fetch = jest
        .fn()
        .mockResolvedValueOnce(issued(given)) as typeof fetch;
      const { expiresIn } = await service.clientToken(
        'guardian-sa-agent',
        'secret',
      );
      expect(expiresIn).toBe(told);
    }
  });

  it('form-urldecodes a Basic id and secret only at the token endpoint (RFC 6749 2.3.1)', () => {
    const basic = (raw: string) => Buffer.from(raw).toString('base64');
    const encoded = basic('guardian-sa-x:a%2Bb%3Ac+d');
    expect(decodeBasic(encoded, { formEncoded: true })).toEqual({
      clientId: 'guardian-sa-x',
      clientSecret: 'a+b:c d',
    });
    expect(decodeBasic(encoded)).toEqual({
      clientId: 'guardian-sa-x',
      clientSecret: 'a%2Bb%3Ac+d',
    });
    expect(() =>
      decodeBasic(basic('guardian-sa-x:%E0'), { formEncoded: true }),
    ).toThrow(UnauthorizedException);
  });

  it('rejects Basic credentials for non-service-account clients before contacting Keycloak', async () => {
    const { service } = makeService();
    const fetchMock = jest.fn();
    global.fetch = fetchMock as typeof fetch;

    for (const badClient of [
      'guardian-app',
      'guardian-accounts',
      'guardian-audit',
      'guardian-service-accounts',
    ]) {
      const basic = `Basic ${Buffer.from(`${badClient}:any-secret`).toString('base64')}`;
      await expect(service.authenticate(basic, '203.0.113.10')).rejects.toThrow(
        UnauthorizedException,
      );
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('maps upstream 429, 408, and JSON-array 200 responses from Keycloak to 503 ServiceUnavailableException', async () => {
    const { service } = makeService();

    for (const status of [429, 408]) {
      global.fetch = jest
        .fn()
        .mockResolvedValueOnce(
          new Response('upstream busy', { status }),
        ) as typeof fetch;
      await expect(
        service.clientToken('guardian-sa-agent', 'secret'),
      ).rejects.toThrow(ServiceUnavailableException);
    }

    global.fetch = jest.fn().mockResolvedValueOnce(
      new Response('[]', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ) as typeof fetch;
    await expect(
      service.clientToken('guardian-sa-agent', 'secret'),
    ).rejects.toThrow(
      new ServiceUnavailableException('Invalid identity provider response'),
    );
  });
});
