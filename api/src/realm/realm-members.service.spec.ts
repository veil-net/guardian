import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { GuardianRole } from '../auth/roles';
import type { Actor } from '../common/actor';
import { RealmMembersService } from './realm-members.service';

function fakeDb(selectResults: unknown[][], writeResults: unknown[][] = []) {
  let sIdx = 0;
  let wIdx = 0;
  const nextSelect = () => Promise.resolve(selectResults[sIdx++] ?? []);
  const nextWrite = () => Promise.resolve(writeResults[wIdx++] ?? []);

  const selectChain = (): Record<string, unknown> => {
    const obj: Record<string, unknown> = {
      from: () => obj,
      where: () => obj,
      limit: () => nextSelect(),
      orderBy: () => nextSelect(),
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
      onConflictDoUpdate: () => obj,
      set: () => obj,
      where: () => obj,
      returning: () => nextWrite(),
      then: (
        onFulfilled: (v: unknown) => unknown,
        onRejected?: (e: unknown) => unknown,
      ) => Promise.resolve(undefined).then(onFulfilled, onRejected),
    };
    return obj;
  };

  const tx = {
    select: () => selectChain(),
    insert: () => writeChain(),
    update: () => writeChain(),
  };

  return {
    ...tx,
    transaction: <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
  };
}

describe('RealmMembersService', () => {
  const actor: Actor = {
    subject: 'admin-sub',
    username: 'sec-admin',
    sourceAddr: '127.0.0.1',
  };

  it('refuses assigning scoped managers to the depth-0 root guardian realm', async () => {
    const db = fakeDb([[{ id: 'root-id', depth: 0, status: 'active' }]]);
    const accounts = { one: jest.fn() };
    const svc = new RealmMembersService(db as never, accounts as never);

    await expect(
      svc.add('root-id', { subject: 'u-1', access: 'operator' }, actor),
    ).rejects.toThrow(BadRequestException);
    expect(accounts.one).not.toHaveBeenCalled();
  });

  it('refuses allocating a non-manager account to a sub-realm', async () => {
    const db = fakeDb([[{ id: 'sub-1', depth: 1, status: 'active' }]]);
    const accounts = {
      one: jest.fn().mockResolvedValue({
        id: 'u-aud',
        username: 'ops-aud',
        role: GuardianRole.Auditor,
        externalAuditor: false,
      }),
    };
    const svc = new RealmMembersService(db as never, accounts as never);

    await expect(
      svc.add('sub-1', { subject: 'u-aud', access: 'operator' }, actor),
    ).rejects.toThrow(ConflictException);
  });

  it('provisions a standalone scoped guardian-manager bound to the sub-realm', async () => {
    const now = new Date('2026-12-08T05:00:00Z');
    const db = fakeDb(
      [[{ id: 'sub-1', depth: 1, status: 'active' }]],
      [
        [
          {
            id: 'mem-1',
            realmId: 'sub-1',
            subject: 'u-alice',
            username: 'alice',
            access: 'operator',
            addedBySubject: actor.subject,
            addedByUsername: actor.username,
            addedAt: now,
            removedBySubject: null,
            removedByUsername: null,
            removedAt: null,
          },
        ],
      ],
    );
    const accounts = {
      create: jest.fn().mockResolvedValue({
        account: {
          id: 'u-alice',
          username: 'alice',
          role: GuardianRole.Manager,
          realmScope: 'specific',
        },
        temporaryPassword: 'TempPassword123!',
      }),
      remove: jest.fn(),
    };
    const svc = new RealmMembersService(db as never, accounts as never);

    const res = await svc.provisionAccount(
      'sub-1',
      {
        username: 'alice',
        firstName: 'Alice',
        lastName: 'Chen',
        access: 'operator',
      },
      actor,
    );

    expect(accounts.create).toHaveBeenCalledWith(
      expect.objectContaining({
        username: 'alice',
        role: GuardianRole.Manager,
      }),
      actor,
    );
    expect(res.member.subject).toBe('u-alice');
    expect(res.member.access).toBe('operator');
    expect(res.temporaryPassword).toBe('TempPassword123!');
  });

  it('refuses deleting a scoped manager that belongs to another sub-realm too', async () => {
    const db = fakeDb([
      [{ id: 'sub-1', depth: 1, status: 'active' }],
      [
        {
          id: 'mem-1',
          realmId: 'sub-1',
          subject: 'u-shared',
          username: 'shared',
          access: 'operator',
        },
        {
          id: 'mem-2',
          realmId: 'sub-2',
          subject: 'u-shared',
          username: 'shared',
          access: 'viewer',
        },
      ],
    ]);
    const accounts = { one: jest.fn(), remove: jest.fn() };
    const svc = new RealmMembersService(db as never, accounts as never);

    await expect(
      svc.deleteScopedAccount('sub-1', 'u-shared', actor),
    ).rejects.toThrow(ConflictException);
    expect(accounts.remove).not.toHaveBeenCalled();
  });

  describe('a member’s AI agent', () => {
    /** Accounts, which bring a member's agent down to what they now hold. */
    const accountsWith = (one?: Record<string, unknown>) => ({
      one: jest.fn().mockResolvedValue(one),
      followAgent: jest.fn(() => Promise.resolve()),
    });
    const member = (access: 'operator' | 'viewer') => ({
      id: 'mem-1',
      realmId: 'sub-1',
      subject: 'u-1',
      username: 'mo',
      access,
      addedBySubject: 'admin-sub',
      addedByUsername: 'sec-admin',
      addedAt: new Date(),
      removedAt: null,
    });

    it('is asked to follow its owner when they are removed from a realm', async () => {
      const db = fakeDb(
        [[{ id: 'sub-1', depth: 1, status: 'active' }]],
        [[{ id: 'mem-1', username: 'mo' }]],
      );
      const accounts = accountsWith();
      const svc = new RealmMembersService(db as never, accounts as never);
      await svc.remove('sub-1', 'u-1', actor);
      expect(accounts.followAgent).toHaveBeenCalledWith('u-1', 'mo', actor);
    });

    it('is asked to follow its owner when they only view a realm now', async () => {
      const db = fakeDb(
        [[{ id: 'sub-1', depth: 1, status: 'active' }]],
        [[member('viewer')]],
      );
      const accounts = accountsWith();
      const svc = new RealmMembersService(db as never, accounts as never);
      await svc.updateAccess('sub-1', 'u-1', 'viewer', actor);
      expect(accounts.followAgent).toHaveBeenCalledWith('u-1', 'mo', actor);
    });

    it('is asked to follow its owner when a manager of every realm is given one realm, and so limited to it', async () => {
      const db = fakeDb(
        [[{ id: 'sub-1', depth: 1, status: 'active' }]],
        [[member('operator')]],
      );
      const accounts = accountsWith({
        id: 'u-1',
        username: 'mo',
        role: GuardianRole.Manager,
        realmScope: 'all',
        externalAuditor: false,
        protected: null,
      });
      const svc = new RealmMembersService(db as never, accounts as never);
      await svc.add('sub-1', { subject: 'u-1', access: 'operator' }, actor);
      expect(accounts.followAgent).toHaveBeenCalledWith('u-1', 'mo', actor);
    });

    it('is not asked when nothing was removed', async () => {
      const db = fakeDb([[{ id: 'sub-1', depth: 1, status: 'active' }]], [[]]);
      const accounts = accountsWith();
      const svc = new RealmMembersService(db as never, accounts as never);
      await expect(svc.remove('sub-1', 'u-missing', actor)).rejects.toThrow(
        NotFoundException,
      );
      expect(accounts.followAgent).not.toHaveBeenCalled();
    });
  });

  it('throws 404 when removing a non-existent membership', async () => {
    const db = fakeDb([[{ id: 'sub-1', depth: 1, status: 'active' }]], [[]]);
    const accounts = {};
    const svc = new RealmMembersService(db as never, accounts as never);

    await expect(svc.remove('sub-1', 'u-missing', actor)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('deleteScopedAccount delegates cleanup to accounts.remove without a redundant second update', async () => {
    const db = fakeDb([
      [{ id: 'sub-1', depth: 1, status: 'active' }],
      [
        {
          id: 'mem-1',
          realmId: 'sub-1',
          subject: 'u-only',
          username: 'learner-01',
          access: 'operator',
        },
      ],
    ]);
    const accounts = {
      one: jest.fn().mockResolvedValue({
        id: 'u-only',
        username: 'learner-01',
        role: GuardianRole.Manager,
        realmScope: 'specific',
        externalAuditor: false,
        protected: null,
      }),
      remove: jest.fn().mockResolvedValue(undefined),
    };
    const svc = new RealmMembersService(db as never, accounts as never);

    await expect(
      svc.deleteScopedAccount('sub-1', 'u-only', actor),
    ).resolves.toBeUndefined();
    expect(accounts.remove).toHaveBeenCalledWith('u-only', actor);
  });

  it('provisionAccount rolls back via rollbackCreatedUser (direct Keycloak delete) when DB transaction fails', async () => {
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () =>
              Promise.resolve([{ id: 'sub-1', depth: 1, status: 'active' }]),
          }),
        }),
      }),
      transaction: () => Promise.reject(new Error('postgres unavailable')),
    };
    const accounts = {
      create: jest.fn().mockResolvedValue({
        account: {
          id: 'u-orphan',
          username: 'orphan',
          role: GuardianRole.Manager,
          realmScope: 'all',
        },
        temporaryPassword: 'TempPassword123!',
      }),
      rollbackCreatedUser: jest.fn().mockResolvedValue(undefined),
      remove: jest.fn(),
    };
    const svc = new RealmMembersService(db as never, accounts as never);

    await expect(
      svc.provisionAccount(
        'sub-1',
        {
          username: 'orphan',
          firstName: 'Orphan',
          lastName: 'User',
          access: 'operator',
        },
        actor,
      ),
    ).rejects.toThrow('postgres unavailable');

    expect(accounts.rollbackCreatedUser).toHaveBeenCalledWith('u-orphan');
    expect(accounts.remove).not.toHaveBeenCalled();
  });
});
