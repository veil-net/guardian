import { Readable } from 'node:stream';

import type { AccountsService } from '../accounts/accounts.service';
import { ServiceAccountsController } from './service-accounts.controller';
import type {
  AdminChangeOptions,
  ServiceAccountsService,
} from './service-accounts.service';

describe('ServiceAccountsController', () => {
  it('streams service-account lifecycle events as CSV via GET /service-accounts/events.csv', () => {
    const csv = Readable.from(['at,actor,action\n']);
    const eventsCsv = jest.fn(() => csv);
    const service = {
      eventsCsv,
    } as unknown as ServiceAccountsService;

    const controller = new ServiceAccountsController(
      service,
      {} as AccountsService,
    );
    const file = controller.eventsCsv({});

    expect(eventsCsv).toHaveBeenCalledTimes(1);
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
    );
    await expect(
      controller.update(
        '9c1b2a5e-0000-4000-8000-0000000000aa',
        { scopes: ['realms:read'] },
        { subject: 'root-sub', username: 'root', sourceAddr: null },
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
