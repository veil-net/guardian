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
    const actor = { subject: 'admin-1', name: 'admin' } as unknown as Actor;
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
});
