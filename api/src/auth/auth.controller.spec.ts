import { AuthController } from './auth.controller';
import type { RealmAccessService } from './realm-access.service';
import {
  GuardianRole,
  SERVICE_ACCOUNT_ROLE,
  type GuardianPrincipal,
} from './roles';

describe('AuthController', () => {
  const realmAccess = {
    humanRealmScope: jest.fn(() => Promise.resolve('all' as const)),
    membershipsForSubject: jest.fn(() => Promise.resolve([])),
  } as unknown as RealmAccessService;
  const controller = new AuthController(realmAccess);

  it('returns resolved catalogue permissions for human principals on GET /auth/me', async () => {
    const res = await controller.me({
      subject: 'u-1',
      username: 'auditor',
      roles: [GuardianRole.Auditor],
      kind: 'human',
    });
    expect(res).toMatchObject({
      kind: 'human',
      realmScope: 'all',
    });
    expect((res as { permissions?: string[] }).permissions).toContain(
      'service-accounts:read',
    );
    expect((res as { permissions?: string[] }).permissions).not.toContain(
      'nodes:write',
    );
  });

  it('returns expanded catalogue permissions for service accounts on GET /auth/me', async () => {
    const sa: GuardianPrincipal = {
      subject: 'sa-1',
      roles: [SERVICE_ACCOUNT_ROLE],
      kind: 'service',
      clientId: 'guardian-sa-test',
      serviceAccountId: '00000000-0000-4000-8000-000000000001',
      scopes: ['realms:write', 'telemetry:read'],
      realmScope: 'all',
    };
    const res = await controller.me(sa);
    expect((res as { permissions?: string[] }).permissions).toEqual([
      'realms:read',
      'realms:write',
      'telemetry:read',
    ]);
  });
});
