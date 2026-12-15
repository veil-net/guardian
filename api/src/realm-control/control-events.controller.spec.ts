import { ForbiddenException } from '@nestjs/common';
import { Readable } from 'node:stream';

import type { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import { ControlEventsController } from './control-events.controller';
import type { ControlEventsService } from './control-events.service';

const RANGE = { from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z' };

const person = (role: GuardianRole): GuardianPrincipal => ({
  kind: 'human',
  subject: 'p1',
  roles: [role],
});
const agent = {
  kind: 'service',
  subject: 'sa1',
  roles: [],
} as unknown as GuardianPrincipal;

/**
 * Whose control record each caller reads across realms: a manager of some
 * realms their own, every realm's for those who read every realm, and a
 * service account only with every realm.
 */
describe('ControlEventsController', () => {
  const events = {
    listAll: jest.fn().mockResolvedValue({ items: [], next: null }),
    csvAll: jest.fn().mockReturnValue(Readable.from([])),
  };
  const realmAccess = {
    isServiceAccount: jest.fn((u: GuardianPrincipal) => u.kind === 'service'),
    readableRealmIds: jest.fn(),
    assertAllRealms: jest.fn(),
  };
  const controller = new ControlEventsController(
    events as unknown as ControlEventsService,
    realmAccess as unknown as RealmAccessService,
  );
  beforeEach(() => jest.clearAllMocks());

  it('reads a scoped manager only the realms they hold, in the list and its file', async () => {
    realmAccess.readableRealmIds.mockResolvedValue(['r1', 'r2']);
    await controller.list(RANGE, person(GuardianRole.Manager));
    expect(events.listAll).toHaveBeenCalledWith(expect.anything(), [
      'r1',
      'r2',
    ]);
    await controller.csv(RANGE, person(GuardianRole.Manager));
    expect(events.csvAll).toHaveBeenCalledWith(expect.anything(), ['r1', 'r2']);
    expect(realmAccess.assertAllRealms).not.toHaveBeenCalled();
  });

  it('reads every realm to one who reads every realm', async () => {
    realmAccess.readableRealmIds.mockResolvedValue(null);
    await controller.list(RANGE, person(GuardianRole.Auditor));
    expect(events.listAll).toHaveBeenCalledWith(expect.anything(), null);
  });

  it('holds a service account to every realm', async () => {
    realmAccess.assertAllRealms.mockRejectedValueOnce(
      new ForbiddenException(
        'Cross-realm control events require access to all realms.',
      ),
    );
    await expect(controller.list(RANGE, agent)).rejects.toThrow(
      ForbiddenException,
    );
    expect(events.listAll).not.toHaveBeenCalled();
    expect(realmAccess.readableRealmIds).not.toHaveBeenCalled();

    realmAccess.assertAllRealms.mockResolvedValueOnce(undefined);
    await controller.list(RANGE, agent);
    expect(events.listAll).toHaveBeenCalledWith(expect.anything(), null);
  });
});
