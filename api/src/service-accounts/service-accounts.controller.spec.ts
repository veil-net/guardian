import { Readable } from 'node:stream';

import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import type { AccountsService } from '../accounts/accounts.service';
import type { RealmAccessService } from '../auth/realm-access.service';
import type { GuardianPrincipal } from '../auth/roles';
import { requestPipe } from '../common/dto';
import { ServiceAccountsController } from './service-accounts.controller';
import { UpdateServiceAccountDto } from './service-accounts.dto';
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
  isAdmin: () => true,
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
  /** A scoped manager of lab, as `RealmAccessService.serviceAccountBound` answers for them. */
  const bound = (sa: {
    realmScope: string;
    realmIds: readonly string[];
    scopes: readonly string[];
    agentOwner?: string | null;
  }) =>
    (sa.agentOwner ?? 'm-sub') === 'm-sub' &&
    sa.realmScope === 'specific' &&
    sa.realmIds.length > 0 &&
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
      listBounded: jest.fn(() => Promise.resolve(accounts)),
      validateRealmScope: jest.fn(),
      findOne: jest.fn((id: string) =>
        Promise.resolve(accounts.find((a) => a.id === id)),
      ),
      findMany: jest.fn(() => Promise.resolve(accounts)),
      agentOwners: jest.fn(() => Promise.resolve(new Map<string, string>())),
      events: jest.fn(() => Promise.resolve({ items: [], nextCursor: null })),
      create: jest.fn(() => Promise.resolve({})),
      update: jest.fn(() => Promise.resolve({})),
      rotate: jest.fn(() => Promise.resolve({})),
      revoke: jest.fn(() => Promise.resolve()),
      ...over,
    };
    const realmAccess = {
      serviceAccountBound: jest.fn(() => Promise.resolve(bound)),
      isAdmin: () => false,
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

  it('answers one outside what they hold as not found, and has the service check each change in its own turn', async () => {
    const { c, service } = controller();
    await expect(c.findOne(OUT, MANAGER)).rejects.toThrow(NotFoundException);
    await expect(c.findOne(IN, MANAGER)).resolves.toMatchObject({ id: IN });
    // What they reach is checked as the account stands in the change's own
    // turn (`ServiceAccountsService`), never on a read made before it.
    await c.update(OUT, { enabled: false }, ACTOR, MANAGER);
    await c.rotate(OUT, ACTOR, MANAGER);
    await c.revoke(OUT, ACTOR, MANAGER);
    const within = { within: bound };
    expect(service.update).toHaveBeenCalledWith(
      OUT,
      { enabled: false },
      ACTOR,
      // A manager reaches no other person's agent: their change of their
      // own is its owner's.
      'owner',
      expect.objectContaining(within),
    );
    expect(service.rotate).toHaveBeenCalledWith(OUT, ACTOR, within);
    expect(service.revoke).toHaveBeenCalledWith(OUT, ACTOR, within);
  });

  it('refuses one made beyond what they hold', async () => {
    const { c, service } = controller();
    for (const body of [
      {
        scopes: ['inventory:write'],
        realmScope: 'specific',
        realmIds: ['lab'],
      },
      { scopes: ['nodes:read'], realmScope: 'specific', realmIds: ['office'] },
      { scopes: ['nodes:read'], realmScope: 'all' },
    ]) {
      await expect(
        c.create({ name: 'x', ...body } as never, ACTOR, MANAGER),
      ).rejects.toThrow(
        new ForbiddenException(
          'A manager gives a service account only the realms they operate and the privileges they hold; PKI, TLS endpoints and audit records are an admin’s to give.',
        ),
      );
    }
    expect(service.create).not.toHaveBeenCalled();
  });

  it('hides another person’s agent from them, whoever it is', async () => {
    const { c, service } = controller();
    service.agentOwners.mockResolvedValue(new Map([[IN, 'admin-sub']]));
    expect((await c.list(MANAGER)).serviceAccounts).toEqual([]);
    await expect(c.findOne(IN, MANAGER)).rejects.toThrow(NotFoundException);
    await c.events({}, MANAGER);
    expect(service.events).toHaveBeenCalledWith(expect.anything(), []);
    // Their own agent they see.
    service.agentOwners.mockResolvedValue(new Map([[IN, 'm-sub']]));
    await expect(c.findOne(IN, MANAGER)).resolves.toMatchObject({ id: IN });
  });

  it('reads only the events of the service accounts within what they hold', async () => {
    const { c, service } = controller();
    await c.events({}, MANAGER);
    expect(service.events).toHaveBeenCalledWith(expect.anything(), [IN]);
  });

  it('runs validateRealmScope before bound() in create() so invalid realmScope returns 400 before 403', async () => {
    const validateRealmScope = jest.fn(() => {
      throw new BadRequestException(
        'realmIds must name at least one sub-realm when realmScope is "specific".',
      );
    });
    const { c, service } = controller({ validateRealmScope });
    await expect(
      c.create(
        {
          name: 'bad',
          scopes: ['nodes:read'],
          realmScope: 'specific',
          realmIds: [],
          expiresInDays: 30,
        } as never,
        ACTOR,
        MANAGER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(validateRealmScope).toHaveBeenCalledWith(
      'specific',
      [],
      ['nodes:read'],
    );
    expect(service.create).not.toHaveBeenCalled();
  });

  it('rejects explicit null fields in UpdateServiceAccountDto through requestPipe', async () => {
    const pipe = requestPipe();
    const meta = { type: 'body' as const, metatype: UpdateServiceAccountDto };
    await expect(pipe.transform({ enabled: false }, meta)).resolves.toEqual({
      enabled: false,
    });
    for (const body of [
      { description: null },
      { scopes: null },
      { realmScope: null },
      { realmIds: null },
      { enabled: null },
      { expiresInDays: null },
    ]) {
      await expect(pipe.transform(body, meta)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    }
  });
});
