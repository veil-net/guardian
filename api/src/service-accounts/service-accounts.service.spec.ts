import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import { getTableName, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import { GuardianRole } from '../auth/roles';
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
    const result = nextSelect();
    const obj: Record<string, unknown> = {
      from: () => obj,
      where: () => obj,
      orderBy: () => obj,
      limit: () => result,
      then: (
        onFulfilled: (v: unknown) => unknown,
        onRejected?: (e: unknown) => unknown,
      ) => result.then(onFulfilled, onRejected),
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

/**
 * A database whose selects are answered by the table they read, each in turn,
 * so a test does not hang on the order the service reads them in; writes as
 * {@link fakeDb}'s, recording each `set`, and each select's `where` by its
 * table, as Postgres would be sent it.
 */
function tableDb(
  selects: Record<string, unknown[][]>,
  writeResults: unknown[][] = [],
) {
  const db = fakeDb([], writeResults);
  const sets: Record<string, unknown>[] = [];
  const wheres: { table: string; sql: string; params: unknown[] }[] = [];
  db.select = () => {
    let table = '';
    const next = () => Promise.resolve(selects[table]?.shift() ?? []);
    const obj: Record<string, unknown> = {
      from: (t: Parameters<typeof getTableName>[0]) => {
        table = getTableName(t);
        return obj;
      },
      where: (where: SQL) => {
        wheres.push({ table, ...new PgDialect().sqlToQuery(where) });
        return obj;
      },
      orderBy: () => obj,
      limit: () => next(),
      then: (
        onFulfilled: (v: unknown) => unknown,
        onRejected?: (e: unknown) => unknown,
      ) => next().then(onFulfilled, onRejected),
    };
    return obj;
  };
  const update = db.update;
  db.update = () => {
    const chain = update() as { set: (v: Record<string, unknown>) => unknown };
    const set = chain.set;
    chain.set = (v) => {
      sets.push(v);
      return set(v);
    };
    return chain;
  };
  return { db, sets, wheres };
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

  it('rotateIf skips Keycloak and event recording when predicate is false', async () => {
    const now = new Date();
    const row = {
      id: 'sa-uuid-1',
      name: 'agent-root',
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
    const db = fakeDb([[row], []]);
    const kc = { rotateSecret: jest.fn() };
    const revocations = { revoke: jest.fn() };
    const svc = new ServiceAccountsService(
      db as never,
      kc as never,
      revocations as never,
      { get: () => 'https://guardian.example' } as never,
      noRealms,
    );

    const out = await svc.rotateIf('sa-uuid-1', (c) => c.expired, actor);
    expect(out).toBeNull();
    expect(kc.rotateSecret).not.toHaveBeenCalled();
    expect(revocations.revoke).not.toHaveBeenCalled();
  });

  it('rotateIf rotates when predicate is true', async () => {
    const now = new Date();
    const row = {
      id: 'sa-uuid-1',
      name: 'agent-root',
      description: '',
      clientId: 'guardian-sa-12345678',
      keycloakClientUuid: 'kc-client-1',
      subject: 'kc-sa-sub-1',
      scopes: ['realms:read'],
      realmScope: 'all',
      enabled: true,
      expiresAt: new Date(now.getTime() - 86_400_000),
      lastUsedAt: null,
      createdBySubject: actor.subject,
      createdByUsername: actor.username,
      createdAt: now,
      updatedAt: now,
      revokedBySubject: null,
      revokedByUsername: null,
      revokedAt: null,
    };
    const db = fakeDb([[row], []], [[{ id: 'evt-3' }], []]);
    const kc = {
      rotateSecret: jest.fn().mockResolvedValue('rotated-if-secret'),
    };
    const revocations = { revoke: jest.fn() };
    const svc = new ServiceAccountsService(
      db as never,
      kc as never,
      revocations as never,
      { get: () => 'https://guardian.example' } as never,
      noRealms,
    );

    const out = await svc.rotateIf('sa-uuid-1', (c) => c.expired, actor);
    expect(out?.clientSecret).toBe('rotated-if-secret');
    expect(kc.rotateSecret).toHaveBeenCalledWith(
      'guardian-sa-12345678',
      'kc-client-1',
    );
    expect(revocations.revoke).toHaveBeenCalledWith('kc-sa-sub-1');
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

  describe('an admin’s change of a person’s agent’s privileges', () => {
    const agentRow = {
      ownerSubject: 'alice-sub',
      ownerName: 'alice',
      withheldScopes: [],
      grantedScopes: [],
    };
    /** Alice's role, as Keycloak holds it now. */
    const ownerRoles = jest.fn(() => Promise.resolve([GuardianRole.Manager]));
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
    const held = () => [
      [saRow(['realms:read', 'flow-records:read', 'findings:write'])],
      [],
      [agentRow],
    ];

    it('takes one off, and keeps it off as the admin’s', async () => {
      const sets: Record<string, unknown>[] = [];
      await svc(held(), sets).update(
        'sa-uuid-1',
        { scopes: ['realms:read', 'flow-records:read'] },
        actor,
        'admin',
        { ownerRoles },
      );
      expect(sets).toContainEqual(
        expect.objectContaining({
          scopes: ['realms:read', 'flow-records:read'],
        }),
      );
      expect(sets).toContainEqual({
        withheldScopes: ['findings:write'],
        grantedScopes: [],
      });
    });

    it('gives one its owner holds, kept as the admin’s, and refuses one beyond them, naming it', async () => {
      const sets: Record<string, unknown>[] = [];
      await svc(held(), sets).update(
        'sa-uuid-1',
        {
          scopes: [
            'realms:read',
            'flow-records:read',
            'findings:write',
            'telemetry:read',
          ],
        },
        actor,
        'admin',
        { ownerRoles },
      );
      expect(sets).toContainEqual({
        withheldScopes: [],
        grantedScopes: ['telemetry:read'],
      });
      expect(ownerRoles).toHaveBeenCalledWith('alice-sub');

      await expect(
        svc(held()).update(
          'sa-uuid-1',
          {
            scopes: [
              'realms:read',
              'flow-records:read',
              'findings:write',
              'inventory:write',
            ],
          },
          actor,
          'admin',
          { ownerRoles },
        ),
      ).rejects.toThrow(
        "agent-root is alice's AI agent, which never holds more than its owner: alice does not hold inventory:write.",
      );
    });

    it('puts back one it took off, as it was before', async () => {
      const sets: Record<string, unknown>[] = [];
      await svc(
        [
          [saRow(['realms:read', 'flow-records:read'])],
          [],
          [{ ...agentRow, withheldScopes: ['findings:write'] }],
        ],
        sets,
      ).update(
        'sa-uuid-1',
        { scopes: ['realms:read', 'flow-records:read', 'findings:write'] },
        actor,
        'admin',
        { ownerRoles },
      );
      expect(sets).toContainEqual({ withheldScopes: [], grantedScopes: [] });
    });

    it('answers the same privileges sent back as no change of them, and lets the admin disable it', async () => {
      // The same scopes, sent back with a description, are no change of them:
      // Keycloak is not asked about the owner.
      ownerRoles.mockClear();
      const same: Record<string, unknown>[] = [];
      await svc(held(), same).update(
        'sa-uuid-1',
        {
          scopes: ['findings:write', 'flow-records:read', 'realms:read'],
          description: 'x',
        },
        actor,
        'admin',
        { ownerRoles },
      );
      expect(ownerRoles).not.toHaveBeenCalled();
      expect(same.some((v) => 'withheldScopes' in v)).toBe(false);

      // Disabling is the admin's stop: the agent's next task turned on keeps it.
      const sets: Record<string, unknown>[] = [];
      await svc(held(), sets).update('sa-uuid-1', { enabled: false }, actor);
      expect(sets).toContainEqual(
        expect.objectContaining({ pausedByTasks: false }),
      );

      // An end the admin sets is theirs: the agent's record of the end
      // guardian gave stays, so the two differ and read as the admin's.
      const ends: Record<string, unknown>[] = [];
      await svc(held(), ends).update('sa-uuid-1', { expiresInDays: 7 }, actor);
      expect(ends.filter((v) => !('scopes' in v))).not.toContainEqual(
        expect.objectContaining({ expiresAt: expect.anything() as unknown }),
      );
    });
  });

  describe('an admin’s realm edit of a person’s agent', () => {
    const OPERATED = '0b6c1a5e-0000-4000-8000-0000000000aa';
    const VIEWED = '0b6c1a5e-0000-4000-8000-0000000000bb';
    const OTHER = '0b6c1a5e-0000-4000-8000-0000000000cc';
    const agentRow = { ownerSubject: 'alice-sub', ownerName: 'alice' };
    /**
     * Alice, a manager limited to some realms (or not), owns this agent, which
     * sees these realms; `exist` are the active sub-realms of those named.
     */
    const svc = (
      scope: 'all' | 'specific',
      held: { realmScope: string; realmIds?: string[] },
      exist: string[] = [OPERATED, VIEWED, OTHER],
      agent = true,
    ) => {
      const realmAccess = {
        operatedRealmIds: jest.fn(() =>
          Promise.resolve(scope === 'all' ? null : [OPERATED]),
        ),
      };
      let named: string[] = [];
      const { db } = tableDb(
        {
          service_accounts: [
            [saRow(['realms:read'], { realmScope: held.realmScope })],
          ],
          service_account_realms: [
            (held.realmIds ?? []).map((realmId) => ({
              serviceAccountId: 'sa-uuid-1',
              realmId,
            })),
          ],
          agent_accounts: [agent ? [agentRow] : []],
        },
        [[{ id: 'evt-1' }], [saRow(['realms:read'])], []],
      );
      // The realms named that exist, as `assertSubRealmsExist` reads them.
      const select = db.select;
      db.select = () => {
        const chain = select();
        const from = chain.from as (t: never) => unknown;
        chain.from = (t: never) => {
          from(t);
          if (getTableName(t) === 'realms') {
            chain.where = () => chain;
            chain.then = (ok: (v: unknown) => unknown) =>
              Promise.resolve(
                named.filter((id) => exist.includes(id)).map((id) => ({ id })),
              ).then(ok);
          }
          return chain;
        };
        return chain;
      };
      const service = new ServiceAccountsService(
        db as never,
        {} as never,
        { revoke: jest.fn() } as never,
        { get: () => 'https://guardian.example' } as never,
        realmAccess as never,
      );
      const update = (
        body: Record<string, unknown>,
        options: Parameters<ServiceAccountsService['update']>[4] = {
          ownerRoles: () => Promise.resolve([GuardianRole.Manager]),
        },
      ) => {
        named = (body.realmIds as string[] | undefined) ?? [];
        return service.update('sa-uuid-1', body, actor, 'admin', options);
      };
      return { realmAccess, update };
    };
    const REFUSED = /alice's AI agent.*only the realms alice operates/;

    it('refuses one that adds a realm its owner does not operate, and allows one within', async () => {
      const specific = { realmScope: 'specific', realmIds: [OPERATED] };
      for (const body of [
        { realmIds: [VIEWED] },
        { realmIds: [OPERATED, VIEWED] },
        { realmScope: 'all', realmIds: [] },
        { realmScope: 'own-created', realmIds: [] },
      ]) {
        await expect(svc('specific', specific).update(body)).rejects.toThrow(
          REFUSED,
        );
      }

      // Within the realms she operates.
      const within = svc('specific', { realmScope: 'own-created' });
      await expect(
        within.update({ realmScope: 'specific', realmIds: [OPERATED] }),
      ).resolves.toBeDefined();
      expect(within.realmAccess.operatedRealmIds).toHaveBeenCalledWith(
        expect.objectContaining({ subject: 'alice-sub' }),
      );

      // Her agent may see every realm once she operates every realm.
      await expect(
        svc('all', specific).update({ realmScope: 'all', realmIds: [] }),
      ).resolves.toBeDefined();
    });

    it('judges it by what it adds: realms the agent holds, sent back unchanged, are no change', async () => {
      // The console sends both realm fields with every save. An agent of
      // every realm whose owner reads as limited (an admin the agency IdP
      // left a manager's scope row) has its expiry renewed.
      const all = svc('specific', { realmScope: 'all' });
      await expect(
        all.update({
          description: 'x',
          realmScope: 'all',
          realmIds: [],
          expiresInDays: 30,
        }),
      ).resolves.toBeDefined();
      expect(all.realmAccess.operatedRealmIds).not.toHaveBeenCalled();

      // A realm it still holds that its owner no longer operates (a follow
      // that failed) is not the admin's to untick before saving.
      const behind = { realmScope: 'specific', realmIds: [VIEWED] };
      await expect(
        svc('specific', behind).update({
          description: 'x',
          realmScope: 'specific',
          realmIds: [VIEWED],
        }),
      ).resolves.toBeDefined();
      await expect(
        svc('specific', behind).update({ realmIds: [VIEWED, OPERATED] }),
      ).resolves.toBeDefined();
      await expect(
        svc('specific', behind).update({ realmIds: [VIEWED, OTHER] }),
      ).rejects.toThrow(new RegExp(`${REFUSED.source}, and not ${OTHER}`));

      // Fewer realms than every one is no widening.
      await expect(
        svc('specific', { realmScope: 'all' }).update({
          realmScope: 'specific',
          realmIds: [VIEWED],
        }),
      ).resolves.toBeDefined();
    });

    it('keeps a user’s agent to its owner’s nodes, and bounds no other account so', async () => {
      const bound = { realmScope: 'owned-nodes' };
      const ownerRoles = jest.fn(() => Promise.resolve([GuardianRole.User]));
      for (const body of [
        { realmScope: 'specific', realmIds: [OPERATED] },
        { realmScope: 'all', realmIds: [] },
      ]) {
        await expect(
          svc('all', bound).update(body, { ownerRoles }),
        ).rejects.toThrow(/alice's AI agent.*only alice's own nodes/);
      }
      // Sent back unchanged with a save, it is no change.
      await expect(
        svc('all', bound).update(
          { description: 'x', realmScope: 'owned-nodes', realmIds: [] },
          { ownerRoles },
        ),
      ).resolves.toBeDefined();
      // Once she manages every realm, an admin may widen it.
      await expect(
        svc('all', bound).update(
          { realmScope: 'all', realmIds: [] },
          {
            ownerRoles: () =>
              Promise.resolve([GuardianRole.Manager, GuardianRole.User]),
          },
        ),
      ).resolves.toBeDefined();
      // An account no person's agent is never bounded to an owner's nodes.
      await expect(
        svc('all', { realmScope: 'all' }, undefined, false).update({
          realmScope: 'owned-nodes',
          realmIds: [],
        }),
      ).rejects.toThrow(/only a person’s AI agent/i);
    });

    it('answers a body that is not valid, or names no realm, before refusing it as the agent’s', async () => {
      // realmIds with every realm, which alone would be refused as the agent's.
      await expect(
        svc('specific', {
          realmScope: 'specific',
          realmIds: [OPERATED],
        }).update({ realmScope: 'all', realmIds: [OTHER] }),
      ).rejects.toThrow(/realmIds may only be provided/);
      // A realm that does not exist, named for a scoped manager's agent.
      await expect(
        svc('specific', { realmScope: 'specific', realmIds: [OPERATED] }, [
          OPERATED,
        ]).update({ realmIds: [OTHER] }),
      ).rejects.toThrow(/active sub-realm/);
    });
  });

  describe('enabling a person’s agent', () => {
    const agentRow = {
      ownerSubject: 'alice-sub',
      ownerName: 'alice',
      withheldScopes: [],
      grantedScopes: [],
    };
    const svc = (
      scopes: string[],
      over: Record<string, unknown> = {},
      operated: string[] | null = null,
    ) => {
      const { db, sets } = tableDb(
        {
          service_accounts: [[saRow(scopes, { enabled: false, ...over })]],
          agent_accounts: [[agentRow], [agentRow]],
          // Every task off.
          agent_tasks: [[]],
        },
        [[{ id: 'evt-1' }], [saRow(scopes)], []],
      );
      const setEnabled = jest.fn();
      const service = new ServiceAccountsService(
        db as never,
        { setEnabled } as never,
        { revoke: jest.fn() } as never,
        { get: () => 'https://guardian.example' } as never,
        { operatedRealmIds: () => Promise.resolve(operated) } as never,
      );
      return { service, sets, setEnabled };
    };
    const roles = (r: GuardianRole[]) => ({
      ownerRoles: () => Promise.resolve(r),
    });

    it('enables it whatever its tasks, as any service account, within what its owner holds', async () => {
      const { service, sets } = svc(['realms:read']);
      await expect(
        service.update(
          'sa-uuid-1',
          { enabled: true },
          actor,
          'admin',
          roles([GuardianRole.Manager]),
        ),
      ).resolves.toBeDefined();
      // The person's enable is theirs: no longer one its tasks paused.
      expect(sets).toContainEqual({ pausedByTasks: false });
    });

    it('refuses to enable one whose owner now holds nothing, or less than it, and writes nothing', async () => {
      // Disabled, deleted or stripped of their role: the hourly follow paused
      // it, and an enable would leave it reading for no one.
      for (const [owner, scopes, named] of [
        [[], ['realms:read'], 'realms:read'],
        [
          [GuardianRole.User],
          ['realms:read', 'inventory:read'],
          'inventory:read',
        ],
      ] as const) {
        const { service, sets, setEnabled } = svc([...scopes], {
          realmScope: owner.length ? 'owned-nodes' : 'all',
        });
        await expect(
          service.update(
            'sa-uuid-1',
            { enabled: true },
            actor,
            'admin',
            roles([...owner]),
          ),
        ).rejects.toThrow(
          `agent-root is alice's AI agent, which never holds more than its owner: alice does not hold ${named}.`,
        );
        expect(sets).toEqual([]);
        expect(setEnabled).not.toHaveBeenCalled();
      }
    });

    it('refuses to enable one seeing realms its owner no longer operates', async () => {
      const { service } = svc(['realms:read'], {}, ['lab']);
      await expect(
        service.update(
          'sa-uuid-1',
          { enabled: true },
          actor,
          'owner',
          roles([GuardianRole.Manager]),
        ),
      ).rejects.toThrow(/only the realms alice operates, and not every realm/);
    });

    it('never gives anyone’s agent but a user’s their own nodes alone', async () => {
      const { service } = svc(['realms:read'], { enabled: true });
      await expect(
        service.update(
          'sa-uuid-1',
          { realmScope: 'owned-nodes' },
          actor,
          'owner',
          roles([GuardianRole.Manager]),
        ),
      ).rejects.toThrow(/only a user's agent is bounded to their own nodes/);
    });

    it('never gives a manager’s agent what a manager reaches only in part', async () => {
      const { service } = svc(['realms:read'], { enabled: true });
      await expect(
        service.update(
          'sa-uuid-1',
          { scopes: ['realms:read', 'pki-certificates:write'] },
          actor,
          'owner',
          roles([GuardianRole.Manager]),
        ),
      ).rejects.toThrow(/alice does not hold pki-certificates:write/);
    });

    it('answers 503, writing nothing, when its owner’s roles cannot be read', async () => {
      const { service, sets } = svc(['realms:read']);
      await expect(
        service.update('sa-uuid-1', { enabled: true }, actor, 'admin', {
          ownerRoles: () => Promise.reject(new Error('keycloak down')),
        }),
      ).rejects.toThrow(
        'Could not check what alice holds, so agent-root was not changed.',
      );
      expect(sets).toEqual([]);
    });

    it('refuses compliance:read and compliance:write when creating or updating a service account with realmScope !== all (A3)', async () => {
      const { db, sets } = tableDb(
        {
          service_accounts: [
            [saRow(['realms:read'], { realmScope: 'specific' })],
            [saRow(['realms:read'], { realmScope: 'specific' })],
          ],
          service_account_realms: [
            [{ serviceAccountId: 'sa-uuid-1', realmId: 'lab' }],
            [{ serviceAccountId: 'sa-uuid-1', realmId: 'lab' }],
          ],
          agent_accounts: [[], []],
        },
        [],
      );
      const service = new ServiceAccountsService(
        db as never,
        {} as never,
        { revoke: jest.fn() } as never,
        { get: () => 'https://guardian.example' } as never,
        noRealms,
      );

      await expect(
        service.create(
          {
            name: 'scoped-compliance',
            scopes: ['compliance:read'],
            realmScope: 'specific',
            realmIds: ['lab'],
            expiresInDays: 30,
          },
          actor,
        ),
      ).rejects.toThrow(
        'compliance:read and compliance:write require realmScope "all".',
      );

      await expect(
        service.update(
          'sa-uuid-1',
          { scopes: ['realms:read', 'compliance:read'] },
          actor,
        ),
      ).rejects.toThrow(
        'compliance:read and compliance:write require realmScope "all".',
      );
      await expect(
        service.create(
          {
            name: 'scoped-compliance-write',
            scopes: ['compliance:write'],
            realmScope: 'specific',
            realmIds: ['lab'],
            expiresInDays: 30,
          },
          actor,
        ),
      ).rejects.toThrow(
        'compliance:read and compliance:write require realmScope "all".',
      );
      await expect(
        service.update(
          'sa-uuid-1',
          { scopes: ['realms:read', 'compliance:write'] },
          actor,
        ),
      ).rejects.toThrow(
        'compliance:read and compliance:write require realmScope "all".',
      );
      expect(sets).toEqual([]);
    });
  });

  describe('what a manager reaches, checked in the change’s own turn', () => {
    const svc = (over: Record<string, unknown> = {}, agentOwner?: string) => {
      const { db, sets } = tableDb(
        {
          service_accounts: [[saRow(['nodes:read'], over)]],
          service_account_realms: [[]],
          agent_accounts: [
            agentOwner
              ? [{ serviceAccountId: 'sa-uuid-1', ownerSubject: agentOwner }]
              : [],
          ],
        },
        [[{ id: 'evt-1' }], [saRow(['nodes:read'])], []],
      );
      const keycloak = {
        setEnabled: jest.fn(),
        rotateSecret: jest.fn(),
        deleteServiceAccountClient: jest.fn(),
      };
      return {
        service: new ServiceAccountsService(
          db as never,
          keycloak as never,
          { revoke: jest.fn() } as never,
          { get: () => 'https://guardian.example' } as never,
          noRealms,
        ),
        db,
        sets,
        keycloak,
      };
    };
    // What a manager of every realm reaches: no other person's agent, and
    // nothing beyond nodes:read here.
    const within = (sa: {
      scopes: readonly string[];
      agentOwner?: string | null;
    }) =>
      (sa.agentOwner ?? 'm-sub') === 'm-sub' &&
      sa.scopes.every((s) => s === 'nodes:read');

    it('answers an account beyond them as not found, as it stands then, and changes nothing', async () => {
      for (const act of [
        (x: ServiceAccountsService) =>
          x.update('sa-uuid-1', { enabled: false }, actor, 'owner', { within }),
        (x: ServiceAccountsService) => x.rotate('sa-uuid-1', actor, { within }),
        (x: ServiceAccountsService) => x.revoke('sa-uuid-1', actor, { within }),
      ]) {
        const { service, sets, keycloak } = svc({}, 'admin-sub');
        await expect(act(service)).rejects.toThrow(NotFoundException);
        expect(sets).toEqual([]);
        expect(keycloak.setEnabled).not.toHaveBeenCalled();
        expect(keycloak.rotateSecret).not.toHaveBeenCalled();
        expect(keycloak.deleteServiceAccountClient).not.toHaveBeenCalled();
      }
    });

    it('enforces within (404) before revoked (409) so out-of-scope revocation status does not leak', async () => {
      const revokedAt = new Date('2026-06-01T00:00:00.000Z');
      const onlyIf = jest.fn(() => true);
      const actions = [
        (x: ServiceAccountsService) =>
          x.update('sa-uuid-1', { enabled: false }, actor, 'owner', { within }),
        (x: ServiceAccountsService) => x.rotate('sa-uuid-1', actor, { within }),
        (x: ServiceAccountsService) =>
          x.rotateIf('sa-uuid-1', onlyIf, actor, { within }),
        (x: ServiceAccountsService) => x.revoke('sa-uuid-1', actor, { within }),
      ];
      for (const act of actions) {
        const { service, sets, keycloak } = svc({ revokedAt }, 'admin-sub');
        const err = await act(service).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(NotFoundException);
        expect((err as Error).message).toBe('Service account not found');
        expect(sets).toEqual([]);
        expect(keycloak.setEnabled).not.toHaveBeenCalled();
        expect(keycloak.rotateSecret).not.toHaveBeenCalled();
        expect(keycloak.deleteServiceAccountClient).not.toHaveBeenCalled();
        expect(onlyIf).not.toHaveBeenCalled();
      }
      // Missing row emits the exact same 404 message as checkWithin.
      const { db: emptyDb } = tableDb({ service_accounts: [[]] });
      const emptyService = new ServiceAccountsService(
        emptyDb as never,
        {
          setEnabled: jest.fn(),
          rotateSecret: jest.fn(),
          deleteServiceAccountClient: jest.fn(),
        } as never,
        { revoke: jest.fn() } as never,
        { get: () => 'https://guardian.example' } as never,
        noRealms,
      );
      const missingErr = await emptyService
        .update('missing-id', { enabled: false }, actor, 'owner', { within })
        .catch((e: unknown) => e);
      expect(missingErr).toBeInstanceOf(NotFoundException);
      expect((missingErr as Error).message).toBe('Service account not found');

      // Positive control: an in-scope revoked account still reports 409 across all four methods.
      for (const act of actions) {
        const { service, sets, keycloak } = svc({ revokedAt }, 'm-sub');
        await expect(act(service)).rejects.toThrow(ConflictException);
        expect(sets).toEqual([]);
        expect(keycloak.setEnabled).not.toHaveBeenCalled();
        expect(keycloak.rotateSecret).not.toHaveBeenCalled();
        expect(keycloak.deleteServiceAccountClient).not.toHaveBeenCalled();
        expect(onlyIf).not.toHaveBeenCalled();
      }
    });

    it('skips realm and agent lookups on revoked accounts when within is absent', async () => {
      const revokedAt = new Date('2026-06-01T00:00:00.000Z');
      const onlyIf = jest.fn(() => true);
      for (const act of [
        (x: ServiceAccountsService) =>
          x.update('sa-uuid-1', { enabled: false }, actor, 'admin'),
        (x: ServiceAccountsService) => x.rotateIf('sa-uuid-1', onlyIf, actor),
      ]) {
        const { service, db, sets } = svc({ revokedAt });
        const selectSpy = jest.spyOn(db, 'select');
        await expect(act(service)).rejects.toThrow(ConflictException);
        expect(selectSpy).toHaveBeenCalledTimes(1);
        expect(sets).toEqual([]);
        expect(onlyIf).not.toHaveBeenCalled();
      }
    });

    it('checks options.within (403) before assertSubRealmsExist (400) in update', async () => {
      const { service, sets } = svc();
      const realmWithin = (sa: { realmIds?: readonly string[] }) =>
        (sa.realmIds ?? []).every((id) => id === 'lab');
      await expect(
        service.update(
          'sa-uuid-1',
          { realmScope: 'specific', realmIds: ['other-realm'] },
          actor,
          'owner',
          { within: realmWithin },
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(sets).toEqual([]);
    });

    it('refuses a change taking it beyond them, worked out as the service does', async () => {
      const { service, sets } = svc();
      await expect(
        service.update(
          'sa-uuid-1',
          { scopes: ['nodes:read', 'nodes:write'] },
          actor,
          'owner',
          { within },
        ),
      ).rejects.toThrow(/A manager gives a service account only/);
      expect(sets).toEqual([]);
      // Their own agent is theirs to change.
      await expect(
        svc({}, 'm-sub').service.update(
          'sa-uuid-1',
          { description: 'x' },
          actor,
          'owner',
          { within },
        ),
      ).resolves.toBeDefined();
    });
  });

  it('takes its owner’s change as an admin’s, its end kept as theirs', async () => {
    const agentRow = {
      ownerSubject: 'alice-sub',
      ownerName: 'alice',
      withheldScopes: [],
      grantedScopes: [],
    };
    const { db, sets } = tableDb(
      {
        service_accounts: [
          [saRow(['realms:read', 'flow-records:read', 'findings:write'])],
        ],
        agent_accounts: [[agentRow]],
      },
      [[{ id: 'evt-1' }], [saRow(['realms:read', 'findings:write'])], []],
    );
    const service = new ServiceAccountsService(
      db as never,
      { setEnabled: jest.fn() } as never,
      { revoke: jest.fn() } as never,
      { get: () => 'https://guardian.example' } as never,
      noRealms,
    );
    await service.update(
      'sa-uuid-1',
      { scopes: ['realms:read', 'findings:write'], expiresInDays: 30 },
      actor,
      'owner',
      { ownerRoles: () => Promise.resolve([GuardianRole.Manager]) },
    );
    const record = sets.find((x) => 'withheldScopes' in x) as Record<
      string,
      unknown
    >;
    expect(record.withheldScopes).toEqual(['flow-records:read']);
    // Its end is its owner's, as guardian's is: turning a task on near it still renews it.
    expect(record.expiresAt).toBeInstanceOf(Date);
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

  it('decides guardian’s pause of a person’s agent, and records its renewal’s end, in the same turn as its own change', async () => {
    /** The agent's own change, with the pause as this turn reads it; what it set. */
    const agentChange = async (
      enabled: boolean,
      paused: boolean,
      over: Record<string, unknown> = {},
      /** The agent's change; by default, to `enabled` when it is not so already. */
      change?: () => Record<string, unknown>,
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
          if (change) return change();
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

    // Guardian's renewal records the end it gave in the same turn as the
    // account's: written apart, a failure between the two would leave its
    // own end read as an admin's for good.
    const renewal = await agentChange(true, false, {}, () => ({
      expiresInDays: 365,
    }));
    const [accountSet] = renewal.sets.filter((v) => 'scopes' in v);
    expect(renewal.sets).toContainEqual({
      expiresAt: accountSet.expiresAt as Date,
    });

    // Nor does a disable of an account already disabled (an admin's): it
    // stays the admin's, never guardian's pause.
    const already = await agentChange(false, false, { enabled: false }, () => ({
      enabled: false,
    }));
    expect(already.sets).not.toContainEqual(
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
