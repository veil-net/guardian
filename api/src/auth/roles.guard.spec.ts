import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import {
  ALLOW_ROLES_KEY,
  ANY_ACCOUNT_KEY,
  DENY_USER_ONLY_KEY,
  HUMAN_ONLY_KEY,
  REQUIRED_PERMISSIONS_KEY,
  REQUIRED_ROLES_KEY,
} from './decorators';
import type { Permission } from './permissions';
import {
  EXTERNAL_AUDITOR,
  GuardianRole,
  SERVICE_ACCOUNT_ROLE,
  type GuardianPrincipal,
  type PrincipalRole,
  type ServiceAccountScope,
} from './roles';
import { RolesGuard } from './roles.guard';

/** A route's metadata, and the principal on the request. */
function context(
  meta: {
    permissions?: Permission[];
    roles?: PrincipalRole[];
    allowRoles?: PrincipalRole[];
    humanOnly?: boolean;
    denyUserOnly?: boolean;
    anyAccount?: boolean;
  },
  user: Partial<GuardianPrincipal> & { roles: PrincipalRole[] },
): ExecutionContext {
  const handler = () => undefined;
  Reflect.defineMetadata(REQUIRED_PERMISSIONS_KEY, meta.permissions, handler);
  Reflect.defineMetadata(REQUIRED_ROLES_KEY, meta.roles, handler);
  Reflect.defineMetadata(ALLOW_ROLES_KEY, meta.allowRoles, handler);
  Reflect.defineMetadata(HUMAN_ONLY_KEY, meta.humanOnly, handler);
  Reflect.defineMetadata(DENY_USER_ONLY_KEY, meta.denyUserOnly, handler);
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
  const auditor: PrincipalRole[] = [GuardianRole.Auditor];
  const manager: PrincipalRole[] = [GuardianRole.Manager, GuardianRole.User];
  const userOnly: PrincipalRole[] = [GuardianRole.User];
  const admin: PrincipalRole[] = [
    GuardianRole.Admin,
    GuardianRole.Manager,
    GuardianRole.Auditor,
    GuardianRole.User,
  ];

  it('admits an outside auditor only where a route names its role or allowRoles', () => {
    expect(
      guard.canActivate(
        context(
          {
            permissions: ['audit-workspaces:read'],
            allowRoles: [EXTERNAL_AUDITOR],
          },
          { roles: external },
        ),
      ),
    ).toBe(true);
    expect(
      guard.canActivate(
        context({ roles: [EXTERNAL_AUDITOR] }, { roles: external }),
      ),
    ).toBe(true);
    expect(() =>
      guard.canActivate(
        context({ permissions: ['compliance:read'] }, { roles: external }),
      ),
    ).toThrow(ForbiddenException);
    expect(() =>
      guard.canActivate(
        context({ permissions: ['realms:read'] }, { roles: external }),
      ),
    ).toThrow(ForbiddenException);
  });

  it('refuses an outside auditor a route that names no permission or role, except @AnyAccount', () => {
    expect(() => guard.canActivate(context({}, { roles: external }))).toThrow(
      ForbiddenException,
    );
    expect(
      guard.canActivate(context({ anyAccount: true }, { roles: external })),
    ).toBe(true);
    expect(guard.canActivate(context({}, { roles: auditor }))).toBe(true);
    expect(guard.canActivate(context({}, { roles: manager }))).toBe(true);
  });

  it('resolves human permissions from the resource catalogue and keeps branches decoupled', () => {
    // Auditor reads audit-logs and service-accounts, never writes nodes.
    expect(
      guard.canActivate(
        context({ permissions: ['audit-logs:read'] }, { roles: auditor }),
      ),
    ).toBe(true);
    expect(
      guard.canActivate(
        context({ permissions: ['service-accounts:read'] }, { roles: auditor }),
      ),
    ).toBe(true);
    expect(() =>
      guard.canActivate(
        context({ permissions: ['nodes:write'] }, { roles: auditor }),
      ),
    ).toThrow(ForbiddenException);

    // Manager writes nodes, cannot write compliance or reach the stack.
    expect(
      guard.canActivate(
        context({ permissions: ['nodes:write'] }, { roles: manager }),
      ),
    ).toBe(true);
    expect(() =>
      guard.canActivate(
        context({ permissions: ['compliance:write'] }, { roles: manager }),
      ),
    ).toThrow(ForbiddenException);
    expect(() =>
      guard.canActivate(
        context({ permissions: ['stack:read'] }, { roles: manager }),
      ),
    ).toThrow(ForbiddenException);

    // Admin reaches stack:write and everything else.
    expect(
      guard.canActivate(
        context({ permissions: ['stack:write'] }, { roles: admin }),
      ),
    ).toBe(true);
    expect(() =>
      guard.canActivate(
        context({ permissions: ['stack:read'] }, { roles: auditor }),
      ),
    ).toThrow(ForbiddenException);
  });

  it('enforces @DenyUserOnly and @AllowRoles cleanly', () => {
    expect(() =>
      guard.canActivate(
        context(
          { permissions: ['telemetry:read'], denyUserOnly: true },
          { roles: userOnly },
        ),
      ),
    ).toThrow(ForbiddenException);
    expect(
      guard.canActivate(
        context(
          { permissions: ['telemetry:read'], denyUserOnly: true },
          { roles: manager },
        ),
      ),
    ).toBe(true);
    expect(
      guard.canActivate(
        context(
          { permissions: ['nodes:write'], allowRoles: [GuardianRole.User] },
          { roles: userOnly },
        ),
      ),
    ).toBe(true);
    expect(() =>
      guard.canActivate(
        context(
          { permissions: ['nodes:write'], allowRoles: [GuardianRole.User] },
          { roles: auditor },
        ),
      ),
    ).toThrow(ForbiddenException);
  });

  it('refuses a person’s agent bounded to its owner’s nodes where a user is refused', () => {
    const agent: GuardianPrincipal = {
      subject: 'sa-agent',
      roles: [SERVICE_ACCOUNT_ROLE],
      kind: 'service',
      clientId: 'guardian-sa-agent-alice',
      scopes: ['telemetry:read'],
      realmScope: 'owned-nodes',
      nodeOwner: 'u-alice',
    };
    expect(() =>
      guard.canActivate(
        context({ permissions: ['telemetry:read'], denyUserOnly: true }, agent),
      ),
    ).toThrow(ForbiddenException);
    expect(
      guard.canActivate(context({ permissions: ['telemetry:read'] }, agent)),
    ).toBe(true);
    // Any other service account is not a user.
    expect(
      guard.canActivate(
        context(
          { permissions: ['telemetry:read'], denyUserOnly: true },
          { ...agent, realmScope: 'all', nodeOwner: undefined },
        ),
      ),
    ).toBe(true);
  });

  it('authorises service accounts strictly via grantable catalogue permissions (write implies read)', () => {
    const sa: GuardianPrincipal = {
      subject: 'sa-1',
      roles: [SERVICE_ACCOUNT_ROLE],
      kind: 'service',
      clientId: 'guardian-sa-test',
      scopes: ['realms:write', 'telemetry:read'],
      realmScope: 'all',
    };
    expect(guard.canActivate(context({ anyAccount: true }, sa))).toBe(true);
    // Write implies read on the same resource.
    expect(
      guard.canActivate(context({ permissions: ['realms:read'] }, sa)),
    ).toBe(true);
    expect(
      guard.canActivate(context({ permissions: ['realms:write'] }, sa)),
    ).toBe(true);
    // Unheld permission denied.
    expect(() =>
      guard.canActivate(context({ permissions: ['nodes:read'] }, sa)),
    ).toThrow(ForbiddenException);
    // @HumanOnly denies service accounts even if they hold the resource permission.
    expect(() =>
      guard.canActivate(
        context({ permissions: ['realms:read'], humanOnly: true }, sa),
      ),
    ).toThrow(ForbiddenException);
    // Human-only resource denied even if tampered into scopes.
    const tampered: GuardianPrincipal = {
      ...sa,
      scopes: ['service-accounts:write'] as unknown as ServiceAccountScope[],
    };
    expect(() =>
      guard.canActivate(
        context({ permissions: ['service-accounts:write'] }, tampered),
      ),
    ).toThrow(ForbiddenException);
  });
});
