import { Readable } from 'node:stream';

import { ForbiddenException, NotFoundException } from '@nestjs/common';

import type { AccountsService } from '../accounts/accounts.service';
import type { RealmAccessService } from '../auth/realm-access.service';
import type { GuardianPrincipal } from '../auth/roles';
import { ServiceAccountsController } from './service-accounts.controller';
import type {
  AdminChangeOptions,
  ServiceAccountsService,
} from './service-accounts.service';

/** An admin, who sees every service account. */
const ADMIN = {
  subject: 'root-sub',
  username: 'root',
  roles: ['guardian-admin'],
} as GuardianPrincipal;
const EVERY = {
  serviceAccountBound: () => Promise.resolve(null),
} as unknown as RealmAccessService;

describe('ServiceAccountsController', () => {
  it('streams service-account lifecycle events as CSV via GET /service-accounts/events.csv', async () => {
    const csv = Readable.from(['at,actor,action\n']);
    const eventsCsv = jest.fn(() => csv);
    const service = {
      eventsCsv,
    } as unknown as ServiceAccountsService;

    const controller = new ServiceAccountsController(
      service,
      {} as AccountsService,
      EVERY,
    );
    const file = await controller.eventsCsv({}, ADMIN);

    expect(eventsCsv).toHaveBeenCalledWith(expect.anything(), null);
    expect(file).toBeDefined();
  });

  it('checks an admin’s change against what a person’s agent’s owner holds now, in Keycloak', async () => {
    const update = jest.fn(
      (
        _id: string,
        _body: unknown,
        _actor: unknown,
        _from: unknown,
        options: AdminChangeOptions,
      ) => options.ownerRoles!('alice-sub'),
    );
    const rolesOf = jest.fn(() => Promise.resolve(['guardian-manager']));
    const controller = new ServiceAccountsController(
      { update } as unknown as ServiceAccountsService,
      { rolesOf } as unknown as AccountsService,
      EVERY,
    );
    await expect(
      controller.update(
        '9c1b2a5e-0000-4000-8000-0000000000aa',
        { scopes: ['realms:read'] },
        { subject: 'root-sub', username: 'root', sourceAddr: null },
        ADMIN,
      ),
    ).resolves.toEqual(['guardian-manager']);
    expect(update).toHaveBeenCalledWith(
      '9c1b2a5e-0000-4000-8000-0000000000aa',
      { scopes: ['realms:read'] },
      expect.anything(),
      'admin',
      expect.anything(),
    );
    expect(rolesOf).toHaveBeenCalledWith('alice-sub');
  });
});

describe('ServiceAccountsController, for a manager', () => {
  const MANAGER = {
    subject: 'm-sub',
    username: 'm',
    roles: ['guardian-manager'],
  } as GuardianPrincipal;
  const ACTOR = { subject: 'm-sub', username: 'm', sourceAddr: null };
  const IN = '9c1b2a5e-0000-4000-8000-0000000000aa';
  const OUT = '9c1b2a5e-0000-4000-8000-0000000000bb';
  const view = (id: string, realmIds: string[]) => ({
    id,
    realmScope: 'specific',
    realmIds,
    scopes: ['nodes:read'],
  });
  const accounts = [view(IN, ['lab']), view(OUT, ['office'])];
  const bound = (sa: {
    realmIds: readonly string[];
    scopes: readonly string[];
  }) =>
    sa.realmIds.every((r) => r === 'lab') &&
    sa.scopes.every((s) => s !== 'inventory:write');

  function controller(over: Partial<Record<string, jest.Mock>> = {}) {
    const service = {
      list: jest.fn(() =>
        Promise.resolve({
          catalogue: [],
          availableScopes: ['nodes:read', 'nodes:write', 'inventory:write'],
          serviceAccounts: accounts,
        }),
      ),
      findOne: jest.fn((id: string) =>
        Promise.resolve(accounts.find((a) => a.id === id)),
      ),
      findMany: jest.fn(() => Promise.resolve(accounts)),
      events: jest.fn(() => Promise.resolve({ items: [], nextCursor: null })),
      create: jest.fn(() => Promise.resolve({})),
      update: jest.fn(() => Promise.resolve({})),
      rotate: jest.fn(() => Promise.resolve({})),
      revoke: jest.fn(() => Promise.resolve()),
      ...over,
    };
    const realmAccess = {
      serviceAccountBound: jest.fn(() => Promise.resolve(bound)),
    };
    return {
      service,
      c: new ServiceAccountsController(
        service as unknown as ServiceAccountsService,
        { rolesOf: jest.fn() } as unknown as AccountsService,
        realmAccess as unknown as RealmAccessService,
      ),
    };
  }

  it('lists only the service accounts within what they hold', async () => {
    const { c } = controller();
    const list = await c.list(MANAGER);
    expect(list.serviceAccounts.map((s) => s.id)).toEqual([IN]);
  });

  it('offers only the privileges they hold to give', async () => {
    const { c } = controller();
    expect((await c.list(MANAGER)).availableScopes).toEqual([
      'nodes:read',
      'nodes:write',
    ]);
  });

  it('answers one outside what they hold as not found, and changes, rotates or revokes none', async () => {
    const { c, service } = controller();
    await expect(c.findOne(OUT, MANAGER)).rejects.toThrow(NotFoundException);
    await expect(
      c.update(OUT, { enabled: false }, ACTOR, MANAGER),
    ).rejects.toThrow(NotFoundException);
    await expect(c.rotate(OUT, ACTOR, MANAGER)).rejects.toThrow(
      NotFoundException,
    );
    await expect(c.revoke(OUT, ACTOR, MANAGER)).rejects.toThrow(
      NotFoundException,
    );
    expect(service.update).not.toHaveBeenCalled();
    expect(service.rotate).not.toHaveBeenCalled();
    expect(service.revoke).not.toHaveBeenCalled();
    await expect(c.rotate(IN, ACTOR, MANAGER)).resolves.toBeDefined();
  });

  it('refuses one made or changed beyond what they hold', async () => {
    const { c, service } = controller();
    const message =
      'A manager gives a service account only the realms they operate and the privileges they hold.';
    await expect(
      c.create(
        {
          name: 'x',
          scopes: ['inventory:write'],
          realmScope: 'specific',
          realmIds: ['lab'],
        } as never,
        ACTOR,
        MANAGER,
      ),
    ).rejects.toThrow(new ForbiddenException(message));
    await expect(
      c.update(
        IN,
        { realmScope: 'specific', realmIds: ['office'] } as never,
        ACTOR,
        MANAGER,
      ),
    ).rejects.toThrow(new ForbiddenException(message));
    expect(service.create).not.toHaveBeenCalled();
    expect(service.update).not.toHaveBeenCalled();
    await c.update(IN, { enabled: false }, ACTOR, MANAGER);
    expect(service.update).toHaveBeenCalledTimes(1);
  });

  it('reads only the events of the service accounts within what they hold', async () => {
    const { c, service } = controller();
    await c.events({}, MANAGER);
    expect(service.events).toHaveBeenCalledWith(expect.anything(), [IN]);
  });
});
