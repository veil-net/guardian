import type { RealmAccessService } from '../auth/realm-access.service';
import type { GuardianPrincipal } from '../auth/roles';
import type { Actor } from '../common/actor';
import { RealmMembersController } from './realm-members.controller';
import type { RealmMembersService } from './realm-members.service';

describe('RealmMembersController', () => {
  it('records who changed a member’s access, so the agent narrowed with it names them', async () => {
    const members = { updateAccess: jest.fn().mockResolvedValue({}) };
    const realmAccess = {
      assertRealmAccess: jest.fn().mockResolvedValue(undefined),
    };
    const controller = new RealmMembersController(
      members as unknown as RealmMembersService,
      realmAccess as unknown as RealmAccessService,
    );
    const actor: Actor = {
      subject: 'admin-1',
      username: 'admin',
      sourceAddr: null,
    };
    await controller.updateAccess(
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002',
      { access: 'viewer' } as never,
      { subject: 'admin-1' } as GuardianPrincipal,
      actor,
    );
    expect(members.updateAccess).toHaveBeenCalledWith(
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002',
      'viewer',
      actor,
    );
  });

  it('requires all-realms write access when attaching an existing account by subject', async () => {
    const members = { add: jest.fn().mockResolvedValue({}) };
    const realmAccess = {
      assertAllRealms: jest.fn().mockResolvedValue(undefined),
    };
    const controller = new RealmMembersController(
      members as unknown as RealmMembersService,
      realmAccess as unknown as RealmAccessService,
    );
    const user = { subject: 'mgr-1' } as GuardianPrincipal;
    const actor: Actor = {
      subject: 'mgr-1',
      username: 'mgr',
      sourceAddr: null,
    };
    await controller.add(
      '00000000-0000-4000-8000-000000000001',
      { subject: '00000000-0000-4000-8000-000000000002' },
      user,
      actor,
    );
    expect(realmAccess.assertAllRealms).toHaveBeenCalledWith(
      user,
      expect.any(String),
      'write',
    );
  });
});
