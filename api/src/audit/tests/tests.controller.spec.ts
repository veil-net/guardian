import type { RealmAccessService } from '../../auth/realm-access.service';
import type { GuardianPrincipal } from '../../auth/roles';
import type { AuditTestsService } from './audit-tests.service';
import { TestsController } from './tests.controller';

describe('TestsController', () => {
  it('passes write purpose to assertAllRealms for run and configure', async () => {
    const tests = {
      run: jest.fn().mockResolvedValue(undefined),
      list: jest.fn().mockResolvedValue([]),
      configure: jest.fn().mockResolvedValue({ id: 't-1' }),
    };
    const realmAccess = {
      assertAllRealms: jest.fn().mockResolvedValue(undefined),
    };
    const controller = new TestsController(
      tests as unknown as AuditTestsService,
      realmAccess as unknown as RealmAccessService,
    );
    const user = {
      subject: 'u-both',
      username: 'both',
    } as GuardianPrincipal;

    await controller.run(user);
    expect(realmAccess.assertAllRealms).toHaveBeenNthCalledWith(
      1,
      user,
      expect.any(String),
      'write',
    );

    await controller.configure('t-1', { deadlineDays: 7 }, user);
    expect(realmAccess.assertAllRealms).toHaveBeenNthCalledWith(
      2,
      user,
      expect.any(String),
      'write',
    );
  });
});
