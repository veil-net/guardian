import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { ANY_ACCOUNT_KEY, REQUIRED_ROLES_KEY } from './decorators';
import { EXTERNAL_AUDITOR, GuardianRole, type PrincipalRole } from './roles';
import { RolesGuard } from './roles.guard';

/** A route's metadata, and the principal on the request. */
function context(
  meta: { roles?: PrincipalRole[]; anyAccount?: boolean },
  roles: PrincipalRole[],
): ExecutionContext {
  const handler = () => undefined;
  Reflect.defineMetadata(REQUIRED_ROLES_KEY, meta.roles, handler);
  Reflect.defineMetadata(ANY_ACCOUNT_KEY, meta.anyAccount, handler);
  return {
    getHandler: () => handler,
    getClass: () => class {},
    switchToHttp: () => ({
      getRequest: () => ({
        user: { subject: 's', roles },
        method: 'GET',
        url: '/x',
      }),
    }),
  } as unknown as ExecutionContext;
}

describe('RolesGuard', () => {
  const guard = new RolesGuard(new Reflector());
  const external: PrincipalRole[] = [EXTERNAL_AUDITOR];
  const auditor: PrincipalRole[] = [GuardianRole.Auditor, GuardianRole.User];

  it('admits an outside auditor only where a route names its role', () => {
    expect(
      guard.canActivate(
        context({ roles: [GuardianRole.Auditor, EXTERNAL_AUDITOR] }, external),
      ),
    ).toBe(true);
    expect(() =>
      guard.canActivate(context({ roles: [GuardianRole.Auditor] }, external)),
    ).toThrow(ForbiddenException);
    expect(() =>
      guard.canActivate(context({ roles: [GuardianRole.User] }, external)),
    ).toThrow(ForbiddenException);
  });

  it('refuses an outside auditor a route that names no role, but /auth/me', () => {
    expect(() => guard.canActivate(context({}, external))).toThrow(
      ForbiddenException,
    );
    expect(guard.canActivate(context({ anyAccount: true }, external))).toBe(
      true,
    );
    // Anyone on the ladder reaches a route that names no role, as before.
    expect(guard.canActivate(context({}, auditor))).toBe(true);
  });

  it('gives the outside auditor nothing of the ladder', () => {
    expect(() =>
      guard.canActivate(context({ roles: [EXTERNAL_AUDITOR] }, auditor)),
    ).toThrow(ForbiddenException);
  });
});
