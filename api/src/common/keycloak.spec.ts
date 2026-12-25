import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { KeycloakServiceClient, type KeycloakClientSpec } from './keycloak';

/** A second client on the same base, with its own words. */
class OtherClient extends KeycloakServiceClient {
  constructor(spec: Partial<KeycloakClientSpec>) {
    super({
      keycloakUrl: null,
      realm: 'guardian',
      clientId: 'guardian-other',
      clientSecret: 'secret',
      purpose: 'Other reading',
      docs: 'docs/other.md#other',
      grants: 'its service account to its one role',
      notFound: 'There is no such thing',
      conflict: 'That thing exists',
      ...spec,
    });
  }

  read(path: string): Promise<unknown> {
    return this.call('GET', path);
  }
}

/**
 * The plumbing every Keycloak client shares, spoken in the words of the client
 * that uses it. `keycloak-admin.client.spec.ts` covers the token, the retry and
 * the refusals as `guardian-accounts`; this proves none of its words are fixed.
 */
describe('KeycloakServiceClient', () => {
  let server: Server;
  let url: string;
  const seen: string[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      const send = (status: number, body: unknown = {}) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.url?.endsWith('/protocol/openid-connect/token')) {
        return send(200, { access_token: 't', expires_in: 300 });
      }
      if (req.url?.endsWith('/missing')) return send(404, {});
      if (req.url?.endsWith('/taken')) return send(409, {});
      if (req.url?.endsWith('/forbidden')) return send(403, {});
      return send(200, { ok: true });
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/auth`;
  });
  afterAll(() => new Promise((resolve) => server.close(resolve)));

  it('acts under its own realm, as its own client', async () => {
    await expect(
      new OtherClient({ keycloakUrl: url }).read('/events?max=1'),
    ).resolves.toEqual({ ok: true });
    expect(seen).toContain('GET /auth/admin/realms/guardian/events?max=1');
  });

  it('refuses in the words of the client that was refused', async () => {
    const client = new OtherClient({ keycloakUrl: url });
    await expect(client.read('/missing')).rejects.toThrow(
      new NotFoundException('There is no such thing'),
    );
    await expect(client.read('/taken')).rejects.toThrow(
      new ConflictException('That thing exists'),
    );
    await expect(client.read('/forbidden')).rejects.toThrow(
      new ServiceUnavailableException(
        'Keycloak denied this call to the guardian-other client. Run ./setup.sh ' +
          'to reset its service account to its one role.',
      ),
    );
  });

  it('says what it is for when it cannot run, or Keycloak does not answer', async () => {
    const unset = new OtherClient({});
    expect(unset.configured).toBe(false);
    await expect(unset.read('/x')).rejects.toThrow(
      'Other reading requires the guardian-other client and its secret. ' +
        'Run ./setup.sh to create both; see docs/other.md#other.',
    );
    await expect(
      new OtherClient({ keycloakUrl: 'http://127.0.0.1:9/auth' }).read('/x'),
    ).rejects.toThrow(
      /^Keycloak is not responding\. Other reading is unavailable/,
    );
  });

  it('throws ServiceUnavailableException when reading the response body fails (timeout/abort/reset)', async () => {
    const client = new OtherClient({ keycloakUrl: url });
    const fakeResponse = {
      ok: true,
      status: 200,
      headers: new Headers(),
      text: () => Promise.reject(new DOMException('timed out', 'TimeoutError')),
    } as unknown as Response;
    const origFetch = globalThis.fetch;
    jest
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce((input, init) => origFetch(input, init))
      .mockResolvedValueOnce(fakeResponse);

    try {
      await expect(client.read('/reset')).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    } finally {
      jest.restoreAllMocks();
    }
  });
});
