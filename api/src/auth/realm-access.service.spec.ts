import { ForbiddenException, NotFoundException } from '@nestjs/common';

import {
  GuardianRole,
  REALM_MEMBER,
  SERVICE_ACCOUNT_ROLE,
  type GuardianPrincipal,
} from './roles';
import { RealmAccessService } from './realm-access.service';

/**
 * Minimal Drizzle mock matching the chained `.select().from().where()...`
 * calls `RealmAccessService` executes. Each test configures the returned rows
 * by table / query sequence.
 */
function fakeDb(results: unknown[][]) {
  let idx = 0;
  const next = () => Promise.resolve(results[idx++] ?? []);
  const chain = (): Record<string, unknown> => {
    const obj: Record<string, unknown> = {
      from: () => obj,
      innerJoin: () => obj,
      where: () => obj,
      limit: () => next(),
      orderBy: () => next(),
      then: (
        onFulfilled: (v: unknown) => unknown,
        onRejected?: (e: unknown) => unknown,
      ) => next().then(onFulfilled, onRejected),
    };
    return obj;
  };
  return {
    select: () => chain(),
  };
}

describe('RealmAccessService', () => {
  const admin: GuardianPrincipal = {
    subject: 'u-admin',
    roles: [
      GuardianRole.Admin,
      GuardianRole.Manager,
      GuardianRole.Auditor,
      GuardianRole.User,
    ],
  };

  const member: GuardianPrincipal = {
    subject: 'u-student-1',
    username: 'alice',
    roles: [REALM_MEMBER],
  };

  const saAll: GuardianPrincipal = {
    subject: 'sa-sub-all',
    username: 'service-account-guardian-sa-1',
    roles: [SERVICE_ACCOUNT_ROLE],
    kind: 'service',
    serviceAccountId: 'sa-1',
    scopes: ['realms:read', 'telemetry:read'],
    realmScope: 'all',
  };

  const saSpecific: GuardianPrincipal = {
    subject: 'sa-sub-spec',
    username: 'service-account-guardian-sa-2',
    roles: [SERVICE_ACCOUNT_ROLE],
    kind: 'service',
    serviceAccountId: 'sa-2',
    scopes: ['realms:read', 'nodes:manage'],
    realmScope: 'specific',
  };

  const saOwn: GuardianPrincipal = {
    subject: 'sa-sub-own',
    username: 'service-account-guardian-sa-3',
    roles: [SERVICE_ACCOUNT_ROLE],
    kind: 'service',
    serviceAccountId: 'sa-3',
    scopes: ['realms:manage', 'nodes:manage'],
    realmScope: 'own-created',
  };

  it('grants unrestricted realm visibility to ladder roles and all-scope service accounts', async () => {
    const svc = new RealmAccessService(fakeDb([]) as never);
    await expect(svc.readableRealmIds(admin)).resolves.toBeNull();
    await expect(svc.readableRealmIds(saAll)).resolves.toBeNull();
    await expect(
      svc.assertRealmAccess('any-realm', admin, 'operator'),
    ).resolves.toBeUndefined();
    await expect(
      svc.assertRealmAccess('any-realm', saAll, 'operator'),
    ).resolves.toBeUndefined();
  });

  it('returns only active assigned sub-realms for a realm member', async () => {
    const svc = new RealmAccessService(
      fakeDb([[{ realmId: 'sub-1' }, { realmId: 'sub-2' }]]) as never,
    );
    await expect(svc.readableRealmIds(member)).resolves.toEqual([
      'sub-1',
      'sub-2',
    ]);
  });

  it('throws 404 when a realm member probes an unassigned sub-realm or root realm', async () => {
    const svc = new RealmAccessService(fakeDb([[]]) as never);
    await expect(
      svc.assertRealmAccess('other-student-realm', member, 'viewer'),
    ).rejects.toThrow(NotFoundException);
  });

  it('allows viewer reads and rejects operator writes for a viewer realm member', async () => {
    const svcViewer = new RealmAccessService(
      fakeDb([[{ access: 'viewer' }], [{ access: 'viewer' }]]) as never,
    );
    await expect(
      svcViewer.assertRealmAccess('sub-1', member, 'viewer'),
    ).resolves.toBeUndefined();
    await expect(
      svcViewer.assertRealmAccess('sub-1', member, 'operator'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('allows operator writes for an operator realm member', async () => {
    const svcOp = new RealmAccessService(
      fakeDb([[{ access: 'operator' }]]) as never,
    );
    await expect(
      svcOp.assertRealmAccess('sub-1', member, 'operator'),
    ).resolves.toBeUndefined();
  });

  it('restricts specific-scope service accounts to service_account_realms rows (404 outside)', async () => {
    const svc = new RealmAccessService(
      fakeDb([
        [{ realmId: 'sub-allowed' }],
        [{ realmId: 'sub-allowed' }],
        [],
      ]) as never,
    );
    await expect(svc.readableRealmIds(saSpecific)).resolves.toEqual([
      'sub-allowed',
    ]);
    await expect(
      svc.assertRealmAccess('sub-allowed', saSpecific, 'operator'),
    ).resolves.toBeUndefined();
    await expect(
      svc.assertRealmAccess('sub-denied', saSpecific, 'viewer'),
    ).rejects.toThrow(NotFoundException);
  });

  it('restricts own-created service accounts to sub-realms they minted (404 outside)', async () => {
    const svc = new RealmAccessService(
      fakeDb([[{ id: 'sub-mine' }], [{ id: 'sub-mine' }], []]) as never,
    );
    await expect(svc.readableRealmIds(saOwn)).resolves.toEqual(['sub-mine']);
    await expect(
      svc.assertRealmAccess('sub-mine', saOwn, 'operator'),
    ).resolves.toBeUndefined();
    await expect(
      svc.assertRealmAccess('sub-prod', saOwn, 'viewer'),
    ).rejects.toThrow(NotFoundException);
  });

  it('assertAllRealms allows ladder humans and realmScope=all SAs, blocks scoped SAs and realm members', () => {
    const svc = new RealmAccessService(fakeDb([]) as never);
    expect(() => svc.assertAllRealms(admin)).not.toThrow();
    expect(() => svc.assertAllRealms(saAll)).not.toThrow();
    expect(() => svc.assertAllRealms(saSpecific)).toThrow(ForbiddenException);
    expect(() => svc.assertAllRealms(saOwn)).toThrow(ForbiddenException);
    expect(() => svc.assertAllRealms(member)).toThrow(ForbiddenException);
  });
});
