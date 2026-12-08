import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { GuardianRole, REALM_MEMBER } from '../auth/roles';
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
    };
    return obj;
  };
  const writeChain = (): Record<string, unknown> => {
    const obj: Record<string, unknown> = {
      values: () => obj,
      set: () => obj,
      where: () => obj,
      returning: () => nextWrite(),
    };
    return obj;
  };

  return {
    select: () => selectChain(),
    insert: () => writeChain(),
    update: () => writeChain(),
  };
}

describe('RealmMembersService', () => {
  const actor: Actor = {
    subject: 'admin-sub',
    username: 'sec-admin',
    sourceAddr: '127.0.0.1',
  };

  it('refuses assigning scoped members to the depth-0 root guardian realm', async () => {
    const db = fakeDb([[{ id: 'root-id', depth: 0, status: 'active' }]]);
    const accounts = { one: jest.fn() };
    const svc = new RealmMembersService(db as never, accounts as never);

    await expect(
      svc.add('root-id', { subject: 'u-1', access: 'operator' }, actor),
    ).rejects.toThrow(BadRequestException);
    expect(accounts.one).not.toHaveBeenCalled();
  });

  it('refuses adding a ladder account as a scoped realm member', async () => {
    const db = fakeDb([[{ id: 'sub-1', depth: 1, status: 'active' }]]);
    const accounts = {
      one: jest.fn().mockResolvedValue({
        id: 'u-mgr',
        username: 'ops-mgr',
        role: GuardianRole.Manager,
        realmMember: false,
      }),
    };
    const svc = new RealmMembersService(db as never, accounts as never);

    await expect(
      svc.add('sub-1', { subject: 'u-mgr', access: 'operator' }, actor),
    ).rejects.toThrow(ConflictException);
  });

  it('provisions a standalone guardian-realm-member account bound to the sub-realm', async () => {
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
          role: null,
          realmMember: true,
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
        role: REALM_MEMBER,
      }),
      actor,
    );
    expect(res.member.subject).toBe('u-alice');
    expect(res.member.access).toBe('operator');
    expect(res.temporaryPassword).toBe('TempPassword123!');
  });

  it('refuses deleting a scoped account that belongs to another sub-realm too', async () => {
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
      ],
      [{ id: 'mem-2' }],
    ]);
    const accounts = { one: jest.fn(), remove: jest.fn() };
    const svc = new RealmMembersService(db as never, accounts as never);

    await expect(
      svc.deleteScopedAccount('sub-1', 'u-shared', actor),
    ).rejects.toThrow(ConflictException);
    expect(accounts.remove).not.toHaveBeenCalled();
  });

  it('throws 404 when removing a non-existent membership', async () => {
    const db = fakeDb([[{ id: 'sub-1', depth: 1, status: 'active' }]], [[]]);
    const accounts = {};
    const svc = new RealmMembersService(db as never, accounts as never);

    await expect(svc.remove('sub-1', 'u-missing', actor)).rejects.toThrow(
      NotFoundException,
    );
  });
});
