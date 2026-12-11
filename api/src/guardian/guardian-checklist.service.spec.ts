import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';

import type { Actor } from '../common/actor';
import { GuardianChecklistService } from './guardian-checklist.service';

function fakeDb(selectRows: unknown[] = [], returningRows: unknown[] = []) {
  const selectChain = {
    from: () => Promise.resolve(selectRows),
  };
  const writeChain = {
    values: () => writeChain,
    onConflictDoUpdate: () => writeChain,
    returning: () => Promise.resolve(returningRows),
  };
  const deleteChain = {
    where: () => Promise.resolve(undefined),
  };
  return {
    select: () => selectChain,
    insert: () => writeChain,
    delete: () => deleteChain,
  };
}

describe('GuardianChecklistService', () => {
  const actor: Actor = {
    subject: 'u-admin',
    username: 'sec-admin',
    sourceAddr: '127.0.0.1',
  };
  const prevUrl = process.env.KEYCLOAK_INTERNAL_URL;
  const origFetch = global.fetch;

  afterEach(() => {
    process.env.KEYCLOAK_INTERNAL_URL = prevUrl;
    global.fetch = origFetch;
  });

  it('lists and attests known checklist keys and rejects unknown keys', async () => {
    const now = new Date('2026-12-08T09:00:00Z');
    const row = {
      key: 'idp-outage' as const,
      note: 'Tested outage drill',
      completedBySubject: actor.subject,
      completedByUsername: actor.username,
      completedAt: now,
    };
    const svc = new GuardianChecklistService(fakeDb([row], [row]) as never);

    await expect(svc.list()).resolves.toEqual([
      {
        key: 'idp-outage',
        note: 'Tested outage drill',
        completedByUsername: 'sec-admin',
        completedAt: now.toISOString(),
      },
    ]);
    await expect(
      svc.attest('idp-outage', { note: 'Tested outage drill' }, actor),
    ).resolves.toMatchObject({
      key: 'idp-outage',
      note: 'Tested outage drill',
    });
    await expect(svc.attest('bogus', {}, actor)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('fails cleanly when KEYCLOAK_INTERNAL_URL is unset', async () => {
    delete process.env.KEYCLOAK_INTERNAL_URL;
    const svc = new GuardianChecklistService(fakeDb() as never);
    await expect(
      svc.replaceBootstrapAdmin(
        {
          bootstrapPassword: 'old-password',
          username: 'break-glass-ops',
          password: 'A-Very-Strong-Password-123!',
        },
        actor,
      ),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('refuses using the same username as bootstrap-admin', async () => {
    process.env.KEYCLOAK_INTERNAL_URL = 'https://keycloak:8443/auth';
    const svc = new GuardianChecklistService(fakeDb() as never);
    await expect(
      svc.replaceBootstrapAdmin(
        {
          bootstrapUsername: 'bootstrap-admin',
          bootstrapPassword: 'old-password',
          username: 'BOOTSTRAP-ADMIN',
          password: 'A-Very-Strong-Password-123!',
        },
        actor,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('creates permanent master admin, verifies role, disables bootstrap-admin, and records completion', async () => {
    process.env.KEYCLOAK_INTERNAL_URL = 'https://keycloak:8443/auth';
    const now = new Date('2026-12-08T09:10:00Z');
    const row = {
      key: 'bootstrap-admin' as const,
      note: 'Replaced bootstrap-admin with break-glass administrator secops-bg (TOTP required at first sign-in).',
      completedBySubject: actor.subject,
      completedByUsername: actor.username,
      completedAt: now,
    };
    const calls: { url: string; method: string; body?: string }[] = [];
    const fakeJwt = [
      Buffer.from(JSON.stringify({ alg: 'RS256' })).toString('base64url'),
      Buffer.from(JSON.stringify({ sid: 'current-cli-sid' })).toString(
        'base64url',
      ),
      'sig',
    ].join('.');
    const responses: Response[] = [
      new Response(JSON.stringify({ access_token: fakeJwt }), {
        status: 200,
      }),
      new Response(
        JSON.stringify([
          { id: 'boot-id', username: 'bootstrap-admin', enabled: true },
        ]),
        { status: 200 },
      ),
      new Response(JSON.stringify([]), { status: 200 }),
      new Response(JSON.stringify({ id: 'role-admin', name: 'admin' }), {
        status: 200,
      }),
      new Response(null, {
        status: 201,
        headers: {
          location: 'https://keycloak:8443/auth/admin/realms/master/users/bg-1',
        },
      }),
      new Response(null, { status: 204 }),
      new Response(JSON.stringify([{ id: 'role-admin', name: 'admin' }]), {
        status: 200,
      }),
      // Active sessions of bootstrap-admin fetched BEFORE disabling it
      new Response(
        JSON.stringify([{ id: 'current-cli-sid' }, { id: 'old-browser-sid' }]),
        { status: 200 },
      ),
      // DELETE /sessions/old-browser-sid (skipping current-cli-sid)
      new Response(null, { status: 204 }),
      // PUT /users/boot-id { enabled: false }
      new Response(null, { status: 204 }),
    ];
    global.fetch = jest.fn((input: string | URL | Request, init) => {
      calls.push({
        url:
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url,
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
      return Promise.resolve(responses.shift()!);
    }) as typeof fetch;

    const svc = new GuardianChecklistService(fakeDb([], [row]) as never);
    const result = await svc.replaceBootstrapAdmin(
      {
        bootstrapPassword: 'setup-generated-password',
        username: 'secops-bg',
        password: 'Permanent-Break-Glass-Password-1!',
        firstName: 'Break',
        lastName: 'Glass',
      },
      actor,
    );

    expect(result.breakGlassUsername).toBe('secops-bg');
    expect(result.bootstrapDisabled).toBe(true);
    const createCall = calls.find(
      (c) => c.method === 'POST' && c.url.endsWith('/users'),
    );
    expect(createCall).toBeDefined();
    expect(JSON.parse(createCall!.body!)).toMatchObject({
      username: 'secops-bg',
      enabled: true,
      requiredActions: ['CONFIGURE_TOTP'],
    });
    const deleteSessionIdx = calls.findIndex(
      (c) =>
        c.method === 'DELETE' && c.url.endsWith('/sessions/old-browser-sid'),
    );
    const disableIdx = calls.findIndex(
      (c) => c.method === 'PUT' && c.url.endsWith('/users/boot-id'),
    );
    expect(deleteSessionIdx).toBeGreaterThan(-1);
    expect(disableIdx).toBeGreaterThan(deleteSessionIdx);
    expect(
      calls.some(
        (c) =>
          c.method === 'DELETE' && c.url.endsWith('/sessions/current-cli-sid'),
      ),
    ).toBe(false);
    expect(JSON.parse(calls[disableIdx].body!)).toMatchObject({
      enabled: false,
    });
  });

  it('rolls back the newly created master user and keeps bootstrap-admin enabled if role grant fails', async () => {
    process.env.KEYCLOAK_INTERNAL_URL = 'https://keycloak:8443/auth';
    const calls: { url: string; method: string }[] = [];
    const responses: Response[] = [
      new Response(JSON.stringify({ access_token: 'master-tok' }), {
        status: 200,
      }),
      new Response(
        JSON.stringify([
          { id: 'boot-id', username: 'bootstrap-admin', enabled: true },
        ]),
        { status: 200 },
      ),
      new Response(JSON.stringify([]), { status: 200 }),
      new Response(JSON.stringify({ id: 'role-admin', name: 'admin' }), {
        status: 200,
      }),
      new Response(null, {
        status: 201,
        headers: {
          location: 'https://keycloak:8443/auth/admin/realms/master/users/bg-2',
        },
      }),
      new Response('boom', { status: 500 }),
      new Response(null, { status: 204 }),
    ];
    global.fetch = jest.fn((input: string | URL | Request, init) => {
      calls.push({
        url:
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url,
        method: init?.method ?? 'GET',
      });
      return Promise.resolve(responses.shift()!);
    }) as typeof fetch;

    const svc = new GuardianChecklistService(fakeDb() as never);
    await expect(
      svc.replaceBootstrapAdmin(
        {
          bootstrapPassword: 'setup-generated-password',
          username: 'secops-bg',
          password: 'Permanent-Break-Glass-Password-1!',
        },
        actor,
      ),
    ).rejects.toThrow(ServiceUnavailableException);

    // Rolled back bg-2 and never disabled boot-id.
    expect(
      calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/bg-2')),
    ).toBe(true);
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('returns 409 when a master-realm administrator with the chosen username already exists', async () => {
    process.env.KEYCLOAK_INTERNAL_URL = 'https://keycloak:8443/auth';
    const responses: Response[] = [
      new Response(JSON.stringify({ access_token: 'master-tok' }), {
        status: 200,
      }),
      new Response(
        JSON.stringify([
          { id: 'boot-id', username: 'bootstrap-admin', enabled: true },
        ]),
        { status: 200 },
      ),
      new Response(
        JSON.stringify([
          { id: 'bg-existing', username: 'secops-bg', enabled: true },
        ]),
        { status: 200 },
      ),
      new Response(JSON.stringify({ id: 'role-admin', name: 'admin' }), {
        status: 200,
      }),
    ];
    global.fetch = jest.fn(() =>
      Promise.resolve(responses.shift()!),
    ) as typeof fetch;

    const svc = new GuardianChecklistService(fakeDb() as never);
    await expect(
      svc.replaceBootstrapAdmin(
        {
          bootstrapPassword: 'setup-generated-password',
          username: 'secops-bg',
          password: 'Permanent-Break-Glass-Password-1!',
        },
        actor,
      ),
    ).rejects.toThrow(ConflictException);
  });
});
