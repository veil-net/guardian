import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import {
  ANY_ACCOUNT_KEY,
  REQUIRED_ROLES_KEY,
  REQUIRED_SCOPES_KEY,
} from './decorators';
import {
  EXTERNAL_AUDITOR,
  GuardianRole,
  REALM_MEMBER,
  SERVICE_ACCOUNT_ROLE,
  type GuardianPrincipal,
  type PrincipalRole,
  type ServiceAccountScope,
} from './roles';
import { RolesGuard } from './roles.guard';

/** A route's metadata, and the principal on the request. */
function context(
  meta: {
    roles?: PrincipalRole[];
    scopes?: ServiceAccountScope[];
    anyAccount?: boolean;
  },
  user: Partial<GuardianPrincipal> & { roles: PrincipalRole[] },
): ExecutionContext {
  const handler = () => undefined;
  Reflect.defineMetadata(REQUIRED_ROLES_KEY, meta.roles, handler);
  Reflect.defineMetadata(REQUIRED_SCOPES_KEY, meta.scopes, handler);
  Reflect.defineMetadata(ANY_ACCOUNT_KEY, meta.anyAccount, handler);
  return {
    getHandler: () => handler,
    getClass: () => class {},
    switchToHttp: () => ({
      getRequest: () => ({
        user: { subject: 's', ...user },
        method: 'GET',
        url: '/x',
      }),
    }),
  } as unknown as ExecutionContext;
}

describe('RolesGuard', () => {
  const guard = new RolesGuard(new Reflector());
  const external: PrincipalRole[] = [EXTERNAL_AUDITOR];
  const realmMember: PrincipalRole[] = [REALM_MEMBER];
  const auditor: PrincipalRole[] = [GuardianRole.Auditor, GuardianRole.User];

  it('admits an outside auditor only where a route names its role', () => {
    expect(
      guard.canActivate(
        context(
          { roles: [GuardianRole.Auditor, EXTERNAL_AUDITOR] },
          { roles: external },
        ),
      ),
    ).toBe(true);
    expect(() =>
      guard.canActivate(
        context({ roles: [GuardianRole.Auditor] }, { roles: external }),
      ),
    ).toThrow(ForbiddenException);
    expect(() =>
      guard.canActivate(
        context({ roles: [GuardianRole.User] }, { roles: external }),
      ),
    ).toThrow(ForbiddenException);
  });

  it('refuses an outside auditor a route that names no role, but /auth/me', () => {
    expect(() => guard.canActivate(context({}, { roles: external }))).toThrow(
      ForbiddenException,
    );
    expect(
      guard.canActivate(context({ anyAccount: true }, { roles: external })),
    ).toBe(true);
    // Anyone on the ladder reaches a route that names no role, as before.
    expect(guard.canActivate(context({}, { roles: auditor }))).toBe(true);
  });

  it('gives the outside auditor nothing of the ladder', () => {
    expect(() =>
      guard.canActivate(
        context({ roles: [EXTERNAL_AUDITOR] }, { roles: auditor }),
      ),
    ).toThrow(ForbiddenException);
  });

  it('keeps guardian-realm-member off the ladder and admits it only where opted in', () => {
    expect(() =>
      guard.canActivate(context({}, { roles: realmMember })),
    ).toThrow(ForbiddenException);
    expect(() =>
      guard.canActivate(
        context({ roles: [GuardianRole.User] }, { roles: realmMember }),
      ),
    ).toThrow(ForbiddenException);
    expect(
      guard.canActivate(
        context(
          { roles: [GuardianRole.User, REALM_MEMBER] },
          { roles: realmMember },
        ),
      ),
    ).toBe(true);
    expect(
      guard.canActivate(context({ anyAccount: true }, { roles: realmMember })),
    ).toBe(true);
  });

  it('authorises service accounts strictly via @ServiceScope and fails closed otherwise', () => {
    const sa: GuardianPrincipal = {
      subject: 'sa-1',
      roles: [SERVICE_ACCOUNT_ROLE],
      kind: 'service',
      clientId: 'guardian-sa-test',
      scopes: ['realms:read', 'telemetry:read'],
      realmScope: 'all',
    };
    expect(guard.canActivate(context({ anyAccount: true }, sa))).toBe(true);
    expect(() =>
      guard.canActivate(context({ roles: [GuardianRole.Admin] }, sa)),
    ).toThrow(ForbiddenException);
    expect(() =>
      guard.canActivate(
        context({ roles: [GuardianRole.Admin], scopes: ['realms:manage'] }, sa),
      ),
    ).toThrow(ForbiddenException);
    expect(
      guard.canActivate(
        context({ roles: [GuardianRole.User], scopes: ['realms:read'] }, sa),
      ),
    ).toBe(true);
  });
});
