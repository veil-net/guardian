import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { AccountsService } from '../accounts/accounts.service';
import type { KeycloakAdmin } from '../accounts/keycloak-admin.client';
import type { AnchorClient } from '../anchor/anchor.client';
import { REQUIRED_ROLES_KEY } from '../auth/decorators';
import { GuardianRole } from '../auth/roles';
import type { SealService } from '../crypto/seal.service';
import type { Database } from '../database/database.module';
import type { RealmService } from '../realm/realm.service';
import { ConfluxNodeController } from './conflux-node.controller';
import { ListNodesDto, toNodeView, UpdateNodeDto } from './conflux-node.dto';
import { ConfluxNodeService } from './conflux-node.service';

/**
 * Whose machine it is: handed on by a manager, to an enabled person, with the
 * change and its record written together.
 */
describe('a node’s owner', () => {
  const NODE = {
    id: '6f1c2a5e-0000-4000-8000-000000000001',
    realmId: 'realm-1',
    name: 'gateway-1',
    anchorId: 'anchornode',
    status: 'active',
    ownerSubject: 'sub-commissioner',
    ownerUsername: 'rhea',
  };
  const ACTOR = { subject: 'sub-mgr', username: 'mo', sourceAddr: '10.0.0.9' };
  const NEW_OWNER = { subject: 'sub-ops', username: 'ops-lead' };

  const setup = (node: Record<string, unknown> | null = NODE) => {
    const written: unknown[] = [];
    const recorded: unknown[] = [];
    const locks: string[] = [];
    const tx = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => ({
              for: (strength: string) => {
                locks.push(strength);
                return Promise.resolve(node ? [node] : []);
              },
            }),
          }),
        }),
      }),
      update: () => ({
        set: (values: Record<string, unknown>) => {
          written.push(values);
          return {
            where: () => ({
              returning: () => Promise.resolve([{ ...node, ...values }]),
            }),
          };
        },
      }),
      insert: () => ({
        values: (row: unknown) => {
          recorded.push(row);
          return Promise.resolve();
        },
      }),
    };
    const db = {
      transaction: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    };
    const service = new ConfluxNodeService(
      db as unknown as Database,
      {} as AnchorClient,
      {} as RealmService,
      {} as SealService,
      {} as ConfigService,
    );
    return { service, written, recorded, locks };
  };

  it('hands an active node on, and records it in the same transaction', async () => {
    const { service, written, recorded, locks } = setup();

    const row = await service.setOwner('realm-1', NODE.id, NEW_OWNER, ACTOR);

    expect(locks).toEqual(['update']);
    expect(written).toEqual([
      { ownerSubject: 'sub-ops', ownerUsername: 'ops-lead' },
    ]);
    expect(recorded).toEqual([
      {
        actorSubject: 'sub-mgr',
        actorUsername: 'mo',
        realmId: 'realm-1',
        nodeId: NODE.id,
        action: 'owner-changed',
        outcome: 'done',
        details: {
          from: { subject: 'sub-commissioner', username: 'rhea' },
          to: { subject: 'sub-ops', username: 'ops-lead' },
        },
        sourceAddr: '10.0.0.9',
      },
    ]);
    expect(row).toMatchObject({ ownerSubject: 'sub-ops' });
  });

  it('writes and records nothing when the owner named is the owner it has', async () => {
    const { service, written, recorded } = setup();

    await service.setOwner(
      'realm-1',
      NODE.id,
      { subject: 'sub-commissioner', username: 'rhea' },
      ACTOR,
    );

    expect(written).toEqual([]);
    expect(recorded).toEqual([]);
  });

  it('leaves a revoked node with the owner it had when it was withdrawn', async () => {
    const { service, written, recorded } = setup({
      ...NODE,
      status: 'revoked',
    });

    await expect(
      service.setOwner('realm-1', NODE.id, NEW_OWNER, ACTOR),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(written).toEqual([]);
    expect(recorded).toEqual([]);
  });

  it('is a 404 for a node that is not this realm’s', async () => {
    const { service } = setup(null);

    await expect(
      service.setOwner('realm-1', NODE.id, NEW_OWNER, ACTOR),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('shows the owner in the node’s view', () => {
    const at = new Date('2030-01-01T00:00:00Z');
    const row = { ...NODE, notAfter: at, issuedAt: at, lastRenewedAt: null };
    expect(toNodeView(row as never).owner).toEqual({
      subject: 'sub-commissioner',
      username: 'rhea',
    });
  });

  it('is named by its Keycloak id, and nothing that is not a UUID reaches a Keycloak path', async () => {
    for (const owner of ['.', '..', '../users', 'rhea', '']) {
      expect(
        await validate(plainToInstance(UpdateNodeDto, { owner })),
      ).not.toEqual([]);
      expect(
        await validate(plainToInstance(ListNodesDto, { owner })),
      ).not.toEqual([]);
    }
    const id = '0b6c1a5e-0000-4000-8000-0000000000cc';
    expect(
      await validate(plainToInstance(UpdateNodeDto, { owner: id })),
    ).toEqual([]);
    expect(
      await validate(plainToInstance(ListNodesDto, { owner: id })),
    ).toEqual([]);
  });

  it('is a manager’s to change', () => {
    const roles = Reflect.getMetadata(
      REQUIRED_ROLES_KEY,
      Object.getOwnPropertyDescriptor(
        ConfluxNodeController.prototype,
        'update',
      )!.value as object,
    ) as GuardianRole[];

    expect(roles).toEqual([GuardianRole.Manager]);
  });

  describe('the account it is handed to', () => {
    const accounts = (user: Record<string, unknown>) =>
      new AccountsService(
        {
          getUser: jest.fn(() => Promise.resolve(user)),
        } as unknown as KeycloakAdmin,
        {} as never,
        {} as Database,
        {} as never,
        {
          getOrThrow: () => ({ mode: 'local' }),
        } as unknown as ConfigService,
      );

    it('is an enabled person', async () => {
      await expect(
        accounts({
          id: 'sub-ops',
          username: 'ops-lead',
          enabled: true,
        }).ownerFor('sub-ops'),
      ).resolves.toEqual({ subject: 'sub-ops', username: 'ops-lead' });
    });

    it('is never a disabled account', async () => {
      await expect(
        accounts({
          id: 'sub-ops',
          username: 'ops-lead',
          enabled: false,
        }).ownerFor('sub-ops'),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('is never a service account', async () => {
      await expect(
        accounts({
          id: 'sub-svc',
          username: 'service-account-guardian-audit',
          enabled: true,
          serviceAccountClientId: 'guardian-audit',
        }).ownerFor('sub-svc'),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
