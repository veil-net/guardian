import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

import {
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { KeycloakAdmin } from './keycloak-admin.client';

/** Keycloak, as far as these calls go: a token endpoint and a few admin routes. */
function keycloakStub() {
  const seen: { method: string; url: string; auth?: string; body: string }[] =
    [];
  let tokens = 0;
  /** Tokens Keycloak has stopped honouring before they expire. */
  const refused = new Set<string>();
  const server: Server = createServer((req: IncomingMessage, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      seen.push({
        method: req.method ?? '',
        url: req.url ?? '',
        auth: req.headers.authorization,
        body,
      });
      const send = (status: number, payload?: unknown, headers = {}) => {
        res.writeHead(status, {
          'content-type': 'application/json',
          ...headers,
        });
        res.end(payload === undefined ? '' : JSON.stringify(payload));
      };

      if (req.url?.endsWith('/protocol/openid-connect/token')) {
        tokens += 1;
        // Slow enough that callers overlap.
        setTimeout(
          () => send(200, { access_token: `token-${tokens}`, expires_in: 300 }),
          50,
        );
        return;
      }
      if (refused.has(req.headers.authorization ?? '')) {
        return send(401, { error: 'HTTP 401 Unauthorized' });
      }
      if (req.url?.startsWith('/auth/admin/realms/guardian/users?')) {
        return send(200, [
          { id: 'a', username: 'person', enabled: true },
          {
            id: 'b',
            username: 'service-account-x',
            enabled: true,
            serviceAccountClientId: 'x',
          },
        ]);
      }
      if (
        req.method === 'POST' &&
        req.url === '/auth/admin/realms/guardian/users'
      ) {
        return body.includes('"taken"')
          ? send(409, { errorMessage: 'User exists with same username' })
          : send(201, undefined, {
              location:
                'https://keycloak/auth/admin/realms/guardian/users/new-id',
            });
      }
      if (req.url === '/auth/admin/realms/guardian/users/missing') {
        return send(404, { error: 'User not found' });
      }
      if (req.url === '/auth/admin/realms/guardian/users/forbidden') {
        return send(403, { error: 'unknown_error' });
      }
      // Keycloak 26.8.2's admin API, to a token without the kc-admin-api
      // scope: 401, however fresh the token.
      if (req.url === '/auth/admin/realms/guardian/users/unscoped') {
        return send(401, { error: 'HTTP 401 Unauthorized' });
      }
      send(204);
    });
  });

  return {
    seen,
    tokenCount: () => tokens,
    /** Keycloak stops honouring the token it issued last. */
    refuseCurrent: () => refused.add(`Bearer token-${tokens}`),
    async start(): Promise<string> {
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}/auth`;
    },
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}

const admin = (
  keycloakUrl: string | null,
  clientSecret: string | null = 's3cr:t',
) =>
  new KeycloakAdmin(
    new ConfigService({
      accounts: {
        keycloakUrl,
        realm: 'guardian',
        clientId: 'guardian-accounts',
        clientSecret,
        mode: 'standalone',
      },
    }),
  );

describe('KeycloakAdmin', () => {
  const stub = keycloakStub();
  let url: string;

  beforeAll(async () => {
    url = await stub.start();
  });
  afterAll(() => stub.stop());

  it('asks for one token for many callers, and reuses it', async () => {
    const client = admin(url);
    const before = stub.tokenCount();

    await Promise.all([
      client.listUsers(),
      client.listUsers(),
      client.logout('x'),
    ]);
    await client.listUsers();

    expect(stub.tokenCount() - before).toBe(1);
    const token = stub.seen.find((s) => s.url.endsWith('/token'))!;
    // RFC 6749: each half form-encoded before they are joined -- the colon in
    // the secret must not read as the separator.
    expect(Buffer.from(token.auth!.split(' ')[1], 'base64').toString()).toBe(
      'guardian-accounts:s3cr%3At',
    );
    expect(token.body).toBe('grant_type=client_credentials');
  });

  it('drops a token Keycloak stops honouring and asks for another, once', async () => {
    const client = admin(url);
    await client.listUsers();
    const before = stub.tokenCount();
    stub.refuseCurrent();

    await expect(client.logout('x')).resolves.toBeUndefined();
    expect(stub.tokenCount() - before).toBe(1);
  });

  it('leaves service accounts out of the people it lists', async () => {
    const users = await admin(url).listUsers();
    expect(users.map((u) => u.username)).toEqual(['person']);
  });

  it('reads a new account’s id from where Keycloak says it is', async () => {
    const id = await admin(url).createUser({
      username: 'new',
      firstName: 'N',
      lastName: 'P',
      requiredActions: [],
    });
    expect(id).toBe('new-id');
  });

  it('answers Keycloak’s refusals as this API’s own', async () => {
    const client = admin(url);

    await expect(
      client.createUser({
        username: 'taken',
        firstName: 'T',
        lastName: 'K',
        requiredActions: [],
      }),
    ).rejects.toThrow(new ConflictException('User exists with same username'));
    await expect(client.getUser('missing')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(client.getUser('forbidden')).rejects.toThrow(/\.\/setup\.sh/);
  });

  it('names the admin API scope when even a fresh token is refused', async () => {
    const client = admin(url);
    await client.listUsers();
    const before = stub.tokenCount();

    const refused = client.getUser('unscoped');
    await expect(refused).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(refused).rejects.toThrow(/kc-admin-api/);
    // One fresh token, then the refusal: no loop.
    expect(stub.tokenCount() - before).toBe(1);
  });

  it('says what to run when it has no client to act as', async () => {
    for (const client of [admin(null), admin(url, null)]) {
      expect(client.configured).toBe(false);
      await expect(client.listUsers()).rejects.toThrow(
        ServiceUnavailableException,
      );
    }
  });

  it('says Keycloak is unreachable rather than failing with a socket error', async () => {
    await expect(admin('http://127.0.0.1:9/auth').listUsers()).rejects.toThrow(
      /Keycloak is not responding/,
    );
  });

  it('has no way to grant a client role: there is no such URL in this module', () => {
    for (const file of [
      'keycloak-admin.client.ts',
      'accounts.service.ts',
      '../common/keycloak.ts',
    ]) {
      const source = readFileSync(join(__dirname, file), 'utf8');
      expect(source).not.toMatch(/role-mappings\/clients/);
    }
  });
});
