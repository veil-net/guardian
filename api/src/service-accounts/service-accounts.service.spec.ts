import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import type { Actor } from '../common/actor';
import {
  SERVICE_ACCOUNT_PREFIX,
  assertServiceAccountClientId,
} from './keycloak-service-accounts.client';
import { ServiceAccountsService } from './service-accounts.service';

function fakeDb(selectResults: unknown[][], writeResults: unknown[][] = []) {
  let sIdx = 0;
  let wIdx = 0;
  const nextSelect = () => Promise.resolve(selectResults[sIdx++] ?? []);
  const nextWrite = () => Promise.resolve(writeResults[wIdx++] ?? []);

  const selectChain = (): Record<string, unknown> => {
    const obj: Record<string, unknown> = {
      from: () => obj,
      where: () => obj,
      orderBy: () => obj,
      limit: () => nextSelect(),
      then: (
        onFulfilled: (v: unknown) => unknown,
        onRejected?: (e: unknown) => unknown,
      ) => nextSelect().then(onFulfilled, onRejected),
    };
    return obj;
  };
  const writeChain = (): Record<string, unknown> => {
    const obj: Record<string, unknown> = {
      values: () => obj,
      set: () => obj,
      where: () => obj,
      returning: () => nextWrite(),
      then: (
        onFulfilled: (v: unknown) => unknown,
        onRejected?: (e: unknown) => unknown,
      ) => nextWrite().then(onFulfilled, onRejected),
    };
    return obj;
  };

  const db = {
    select: () => selectChain(),
    insert: () => writeChain(),
    update: () => writeChain(),
    delete: () => writeChain(),
    transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> =>
      fn(db),
  };
  return db;
}

describe('ServiceAccountsService & prefix fence', () => {
  const actor: Actor = {
    subject: 'admin-sub',
    username: 'sec-admin',
    sourceAddr: '127.0.0.1',
  };

  it('refuses any Keycloak clientId that does not carry the guardian-sa- prefix', () => {
    expect(() => assertServiceAccountClientId('guardian-app')).toThrow(
      BadRequestException,
    );
    expect(() => assertServiceAccountClientId('guardian-accounts')).toThrow(
      BadRequestException,
    );
    expect(() => assertServiceAccountClientId('guardian-audit')).toThrow(
      BadRequestException,
    );
    expect(() =>
      assertServiceAccountClientId(`${SERVICE_ACCOUNT_PREFIX}abc12345`),
    ).not.toThrow();
  });

  it('rejects specific realmScope with empty realmIds and all/own-created with realmIds', async () => {
    const svc = new ServiceAccountsService(
      fakeDb([]) as never,
      {} as never,
      { revoke: jest.fn() } as never,
      { get: () => 'https://guardian.example' } as never,
    );

    await expect(
      svc.create(
        {
          name: 'bad-specific',
          scopes: ['realms:read'],
          realmScope: 'specific',
          realmIds: [],
          expiresInDays: 30,
        },
        actor,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      svc.create(
        {
          name: 'bad-all',
          scopes: ['realms:read'],
          realmScope: 'all',
          realmIds: ['11111111-1111-4111-8111-111111111111'],
          expiresInDays: 30,
        },
        actor,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('creates a Keycloak client, stores policy row, and returns secret once', async () => {
    const now = new Date('2026-12-08T06:00:00Z');
    const expires = new Date(now.getTime() + 90 * 86_400_000);
    const db = fakeDb(
      [[]], // no duplicate active name
      [
        [{ id: 'evt-1' }], // write-ahead pending event
        [
          {
            id: 'sa-uuid-1',
            name: 'soc-analyst',
            description: 'SOC flow reviewer',
            clientId: 'guardian-sa-12345678',
            keycloakClientUuid: 'kc-client-1',
            subject: 'kc-sa-sub-1',
            scopes: ['realms:read', 'telemetry:read', 'inventory:read'],
            realmScope: 'all',
            enabled: true,
            expiresAt: expires,
            lastUsedAt: null,
            createdBySubject: actor.subject,
            createdByUsername: actor.username,
            createdAt: now,
            updatedAt: now,
            revokedBySubject: null,
            revokedByUsername: null,
            revokedAt: null,
          },
        ],
        [], // event updated to done
      ],
    );
    const kc = {
      createServiceAccountClient: jest.fn().mockResolvedValue({
        clientId: 'guardian-sa-12345678',
        keycloakClientUuid: 'kc-client-1',
        subject: 'kc-sa-sub-1',
        clientSecret: 'super-secret-value',
      }),
      deleteServiceAccountClient: jest.fn(),
    };
    const revocations = { revoke: jest.fn() };
    const config = {
      get: (key: string) =>
        key === 'guardian.apiUrl'
          ? 'https://guardian.example'
          : 'https://guardian.example/auth',
    };

    const svc = new ServiceAccountsService(
      db as never,
      kc as never,
      revocations as never,
      config as never,
    );

    const created = await svc.create(
      {
        name: 'soc-analyst',
        description: 'SOC flow reviewer',
        scopes: ['realms:read', 'telemetry:read', 'inventory:read'],
        realmScope: 'all',
        expiresInDays: 90,
      },
      actor,
    );

    expect(kc.createServiceAccountClient).toHaveBeenCalledTimes(1);
    expect(created.clientSecret).toBe('super-secret-value');
    expect(created.serviceAccount.name).toBe('soc-analyst');
    expect(created.serviceAccount.realmScope).toBe('all');
    expect(created.mcpUrl).toBe('https://guardian.example/mcp');
  });

  it('revokes tokens and rotates the Keycloak secret on rotate()', async () => {
    const now = new Date('2026-12-08T06:00:00Z');
    const row = {
      id: 'sa-uuid-1',
      name: 'soc-analyst',
      description: '',
      clientId: 'guardian-sa-12345678',
      keycloakClientUuid: 'kc-client-1',
      subject: 'kc-sa-sub-1',
      scopes: ['realms:read'],
      realmScope: 'all',
      enabled: true,
      expiresAt: new Date(now.getTime() + 86_400_000),
      lastUsedAt: null,
      createdBySubject: actor.subject,
      createdByUsername: actor.username,
      createdAt: now,
      updatedAt: now,
      revokedBySubject: null,
      revokedByUsername: null,
      revokedAt: null,
    };
    const db = fakeDb([[row]], [[{ id: 'evt-2' }], []]);
    const kc = {
      rotateSecret: jest.fn().mockResolvedValue('rotated-secret-value'),
    };
    const revocations = { revoke: jest.fn() };

    const svc = new ServiceAccountsService(
      db as never,
      kc as never,
      revocations as never,
      { get: () => 'https://guardian.example' } as never,
    );

    const out = await svc.rotate('sa-uuid-1', actor);
    expect(out.clientSecret).toBe('rotated-secret-value');
    expect(kc.rotateSecret).toHaveBeenCalledWith(
      'guardian-sa-12345678',
      'kc-client-1',
    );
    expect(revocations.revoke).toHaveBeenCalledWith('kc-sa-sub-1');
  });

  it('refuses rotating a revoked service account', async () => {
    const now = new Date('2026-12-08T06:00:00Z');
    const db = fakeDb([
      [
        {
          id: 'sa-uuid-1',
          name: 'old-sa',
          clientId: 'guardian-sa-12345678',
          keycloakClientUuid: 'kc-client-1',
          subject: 'kc-sa-sub-1',
          revokedAt: now,
        },
      ],
    ]);
    const svc = new ServiceAccountsService(
      db as never,
      {} as never,
      { revoke: jest.fn() } as never,
      { get: () => 'https://guardian.example' } as never,
    );

    await expect(svc.rotate('sa-uuid-1', actor)).rejects.toThrow(
      ConflictException,
    );
  });

  it('throws 404 when getting a missing service account', async () => {
    const svc = new ServiceAccountsService(
      fakeDb([[]]) as never,
      {} as never,
      { revoke: jest.fn() } as never,
      { get: () => 'https://guardian.example' } as never,
    );

    await expect(svc.findOne('missing-id')).rejects.toThrow(NotFoundException);
  });
});
