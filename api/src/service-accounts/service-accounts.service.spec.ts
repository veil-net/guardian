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

/** Realm access for a test that changes no agent's realms. */
const noRealms = {} as never;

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
      noRealms,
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
      noRealms,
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
      noRealms,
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
      noRealms,
    );

    await expect(svc.rotate('sa-uuid-1', actor)).rejects.toThrow(
      ConflictException,
    );
  });

  /** A row as the table holds it, scopes and all. */
  const saRow = (scopes: string[], over: Record<string, unknown> = {}) => {
    const now = new Date('2026-12-08T06:00:00Z');
    return {
      id: 'sa-uuid-1',
      name: 'agent-root',
      description: '',
      clientId: 'guardian-sa-12345678',
      keycloakClientUuid: 'kc-client-1',
      subject: 'kc-sa-sub-1',
      scopes,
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
      ...over,
    };
  };

  it('computes a change from the account as it stands in its own turn, so a change made meanwhile is not lost', async () => {
    // The admin's change commits first; the agent's is worked out from what it left.
    const db = fakeDb(
      [
        [saRow(['realms:read', 'pki-certificates:write'])],
        [],
        [], // no person's agent: an ordinary account
        [saRow(['realms:read'])],
        [],
      ],
      [
        [{ id: 'evt-1' }],
        [saRow(['realms:read'])],
        [],
        [{ id: 'evt-2' }],
        [saRow(['realms:read', 'findings:write'])],
        [],
      ],
    );
    const svc = new ServiceAccountsService(
      db as never,
      {} as never,
      { revoke: jest.fn() } as never,
      { get: () => 'https://guardian.example' } as never,
      noRealms,
    );
    const seen: string[][] = [];
    const [, agent] = await Promise.all([
      svc.update('sa-uuid-1', { scopes: ['realms:read'] }, actor),
      svc.update(
        'sa-uuid-1',
        (current) => {
          seen.push([...current.scopes]);
          return { scopes: [...current.scopes, 'findings:write'] };
        },
        actor,
        'agent',
      ),
    ]);
    expect(seen).toEqual([['realms:read']]);
    expect(agent.scopes).toEqual(['realms:read', 'findings:write']);
  });

  it('refuses an admin’s change of a person’s agent’s scopes, and lets them disable it', async () => {
    const agentRow = { ownerSubject: 'alice-sub', ownerName: 'alice' };
    const svc = (
      selects: unknown[][],
      sets: Record<string, unknown>[] = [],
    ) => {
      const db = fakeDb(selects, [
        [{ id: 'evt-1' }],
        [saRow(['realms:read', 'findings:write'], { enabled: false })],
        [],
      ]);
      const update = db.update;
      db.update = () => {
        const chain = update() as {
          set: (v: Record<string, unknown>) => unknown;
        };
        const set = chain.set;
        chain.set = (v) => {
          sets.push(v);
          return set(v);
        };
        return chain;
      };
      return new ServiceAccountsService(
        db as never,
        { setEnabled: jest.fn() } as never,
        { revoke: jest.fn() } as never,
        { get: () => 'https://guardian.example' } as never,
        noRealms,
      );
    };
    await expect(
      svc([[saRow(['realms:read', 'findings:write'])], [], [agentRow]]).update(
        'sa-uuid-1',
        { scopes: ['realms:read'] },
        actor,
      ),
    ).rejects.toThrow(/alice's AI agent.*Disable or revoke/);

    // The same scopes, sent back with a description, are no change of them:
    // the account is a person's agent, so any other answer would be the 409.
    await expect(
      svc([[saRow(['realms:read', 'findings:write'])], [], [agentRow]]).update(
        'sa-uuid-1',
        { scopes: ['findings:write', 'realms:read'], description: 'x' },
        actor,
      ),
    ).resolves.toBeDefined();

    // Disabling is the admin's stop: the agent's next task turned on keeps it.
    const sets: Record<string, unknown>[] = [];
    await svc(
      [[saRow(['realms:read', 'findings:write'])], [], [agentRow]],
      sets,
    ).update('sa-uuid-1', { enabled: false }, actor);
    expect(sets).toContainEqual(
      expect.objectContaining({ pausedByTasks: false }),
    );
  });

  it('refuses an admin’s realm edit of a person’s agent beyond the realms its owner operates, and allows one within', async () => {
    const OPERATED = '0b6c1a5e-0000-4000-8000-0000000000aa';
    const VIEWED = '0b6c1a5e-0000-4000-8000-0000000000bb';
    const agentRow = { ownerSubject: 'alice-sub', ownerName: 'alice' };
    /** Alice, a manager limited to some realms (or not), owns this agent. */
    const svc = (scope: 'all' | 'specific', selects: unknown[][]) => {
      const realmAccess = {
        managerRealmScope: jest.fn(() => Promise.resolve(scope)),
        membershipsForSubject: jest.fn(() =>
          Promise.resolve([
            { realmId: OPERATED, realmName: 'a', access: 'operator' },
            { realmId: VIEWED, realmName: 'b', access: 'viewer' },
          ]),
        ),
      };
      return {
        realmAccess,
        service: new ServiceAccountsService(
          fakeDb(
            [
              [
                saRow(['realms:read'], {
                  realmScope: 'specific',
                }),
              ],
              [{ serviceAccountId: 'sa-uuid-1', realmId: OPERATED }],
              [agentRow],
              ...selects,
            ],
            [[{ id: 'evt-1' }], [saRow(['realms:read'])], []],
          ) as never,
          {} as never,
          { revoke: jest.fn() } as never,
          { get: () => 'https://guardian.example' } as never,
          realmAccess as never,
        ),
      };
    };

    for (const body of [
      { realmIds: [VIEWED] },
      { realmIds: [OPERATED, VIEWED] },
      { realmScope: 'all' as const, realmIds: [] },
      { realmScope: 'own-created' as const, realmIds: [] },
    ]) {
      await expect(
        svc('specific', [[{ id: OPERATED }, { id: VIEWED }]]).service.update(
          'sa-uuid-1',
          body,
          actor,
        ),
      ).rejects.toThrow(/alice's AI agent.*only the realms alice operates/);
    }

    // Within the realms she operates.
    const within = svc('specific', [[{ id: OPERATED }]]);
    await expect(
      within.service.update('sa-uuid-1', { realmIds: [OPERATED] }, actor),
    ).resolves.toBeDefined();
    expect(within.realmAccess.managerRealmScope).toHaveBeenCalledWith(
      expect.objectContaining({ subject: 'alice-sub' }),
    );

    // Her agent may see every realm once she operates every realm.
    await expect(
      svc('all', []).service.update(
        'sa-uuid-1',
        { realmScope: 'all', realmIds: [] },
        actor,
      ),
    ).resolves.toBeDefined();
  });

  it('lets a person’s agent change its own scopes', async () => {
    // The account is a person's agent: were the admin's refusal asked on the
    // agent's own change, whichever read it made would find it, and refuse.
    const agentRow = {
      ownerSubject: 'alice-sub',
      ownerName: 'alice',
      pausedByTasks: false,
    };
    const db = fakeDb(
      [[saRow(['realms:read'])], [], [agentRow], [agentRow]],
      [[{ id: 'evt-1' }], [saRow(['realms:read', 'findings:write'])], []],
    );
    const svc = new ServiceAccountsService(
      db as never,
      {} as never,
      { revoke: jest.fn() } as never,
      { get: () => 'https://guardian.example' } as never,
      noRealms,
    );
    await expect(
      svc.update(
        'sa-uuid-1',
        (current) => ({ scopes: [...current.scopes, 'findings:write'] }),
        actor,
        'agent',
      ),
    ).resolves.toMatchObject({ scopes: ['realms:read', 'findings:write'] });
  });

  it('decides guardian’s pause of a person’s agent in the same turn as its own enable or disable', async () => {
    /** The agent's own change, with the pause as this turn reads it; what it set. */
    const agentChange = async (
      enabled: boolean,
      paused: boolean,
      over: Record<string, unknown> = {},
    ) => {
      const sets: Record<string, unknown>[] = [];
      const db = fakeDb(
        [[saRow(['realms:read'], over)], [], [{ pausedByTasks: paused }]],
        [[{ id: 'evt-1' }], [saRow(['realms:read'], { enabled })], []],
      );
      const update = db.update;
      db.update = () => {
        const chain = update() as {
          set: (v: Record<string, unknown>) => unknown;
        };
        const set = chain.set;
        chain.set = (v) => {
          sets.push(v);
          return set(v);
        };
        return chain;
      };
      const seen: boolean[] = [];
      await new ServiceAccountsService(
        db as never,
        { setEnabled: jest.fn() } as never,
        { revoke: jest.fn() } as never,
        { get: () => 'https://guardian.example' } as never,
        noRealms,
      ).update(
        'sa-uuid-1',
        (current, pausedNow) => {
          seen.push(pausedNow);
          return current.enabled === enabled
            ? { scopes: current.scopes }
            : { enabled };
        },
        actor,
        'agent',
      );
      return { sets, seen };
    };

    // Every task went off: the disable and guardian's record of it, together.
    const off = await agentChange(false, false);
    expect(off.seen).toEqual([false]);
    expect(off.sets).toContainEqual({ pausedByTasks: true });

    // A task on again: what it is worked out from is the record as it stands now.
    const on = await agentChange(true, true, { enabled: false });
    expect(on.seen).toEqual([true]);
    expect(on.sets).toContainEqual({ pausedByTasks: false });

    // A change that neither enables nor disables leaves the record alone.
    const neither = await agentChange(true, false);
    expect(neither.sets).not.toContainEqual(
      expect.objectContaining({ pausedByTasks: expect.anything() as unknown }),
    );
  });

  it('records a change made around an account in one settled row', async () => {
    const inserted: Record<string, unknown>[] = [];
    let updates = 0;
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({ limit: () => Promise.resolve([saRow([])]) }),
        }),
      }),
      insert: () => ({
        values: (v: Record<string, unknown>) => {
          inserted.push(v);
          return Promise.resolve();
        },
      }),
      update: () => {
        updates++;
        return {};
      },
    };
    const svc = new ServiceAccountsService(
      db as never,
      {} as never,
      { revoke: jest.fn() } as never,
      { get: () => 'https://guardian.example' } as never,
      noRealms,
    );
    await svc.note('sa-uuid-1', 'updated', actor, { cadenceMinutes: 60 });
    expect(inserted).toEqual([
      expect.objectContaining({
        serviceAccountId: 'sa-uuid-1',
        action: 'updated',
        outcome: 'done',
        detail: { cadenceMinutes: 60 },
      }),
    ]);
    expect(updates).toBe(0);
  });

  it('reads several accounts, with their realms, in two queries', async () => {
    let selects = 0;
    const db = fakeDb([
      [saRow(['realms:read']), saRow(['findings:write'], { id: 'sa-uuid-2' })],
      [{ serviceAccountId: 'sa-uuid-2', realmId: 'realm-1' }],
    ]);
    const select = db.select;
    db.select = () => {
      selects++;
      return select();
    };
    const svc = new ServiceAccountsService(
      db as never,
      {} as never,
      { revoke: jest.fn() } as never,
      { get: () => 'https://guardian.example' } as never,
      noRealms,
    );
    const found = await svc.findMany(['sa-uuid-1', 'sa-uuid-2']);
    expect(found.map((a) => [a.id, a.realmIds])).toEqual([
      ['sa-uuid-1', []],
      ['sa-uuid-2', ['realm-1']],
    ]);
    expect(selects).toBe(2);
    await expect(svc.findMany([])).resolves.toEqual([]);
    expect(selects).toBe(2);
  });

  it('throws 404 when getting a missing service account', async () => {
    const svc = new ServiceAccountsService(
      fakeDb([[]]) as never,
      {} as never,
      { revoke: jest.fn() } as never,
      { get: () => 'https://guardian.example' } as never,
      noRealms,
    );

    await expect(svc.findOne('missing-id')).rejects.toThrow(NotFoundException);
  });
});
