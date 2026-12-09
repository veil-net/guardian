import { Controller, Get } from '@nestjs/common';
import { CurrentUser, Roles, AnyAccount } from './decorators';
import { resolvePrincipalPermissions } from './permissions';
import { RealmAccessService } from './realm-access.service';
import { GuardianRole, type GuardianPrincipal } from './roles';

@Controller('auth')
export class AuthController {
  constructor(private readonly realmAccess: RealmAccessService) {}

  /**
   * The authenticated principal, as this service understands it.
   *
   * Returns roles, effective realm scope (`all` | `specific` | `owned-nodes` |
   * `none`), active sub-realm allocations for scoped managers, and capability
   * scopes for MCP service accounts.
   */
  @Get('me')
  @AnyAccount()
  async me(@CurrentUser() user: GuardianPrincipal) {
    if (user.kind === 'service') {
      return {
        subject: user.subject,
        username: user.username,
        email: user.email,
        roles: user.roles,
        kind: 'service' as const,
        clientId: user.clientId,
        serviceAccountId: user.serviceAccountId,
        scopes: user.scopes ?? [],
        permissions: resolvePrincipalPermissions(user),
        realmScope: user.realmScope,
        sessionId: user.sessionId,
        expiresAt: user.expiresAt?.toISOString(),
      };
    }

    const realmScope = await this.realmAccess.humanRealmScope(user);
    const memberships =
      realmScope === 'specific'
        ? await this.realmAccess.membershipsForSubject(user.subject)
        : undefined;

    return {
      subject: user.subject,
      username: user.username,
      email: user.email,
      roles: user.roles,
      permissions: resolvePrincipalPermissions(user),
      kind: 'human' as const,
      realmScope,
      ...(memberships ? { memberships } : {}),
      sessionId: user.sessionId,
      expiresAt: user.expiresAt?.toISOString(),
    };
  }

  /**
   * Admin-only reachability probe.
   *
   * Exists so the authorisation chain can be verified end to end against a real
   * token: a caller without `guardian-admin` must receive 403 here while still
   * receiving 200 from /auth/me. Without such a route, RolesGuard is only ever
   * exercised by unit tests that mock the very thing under test.
   */
  @Roles(GuardianRole.Admin)
  @Get('admin-check')
  adminCheck(@CurrentUser('subject') subject: string) {
    return { ok: true, subject, requiredRole: GuardianRole.Admin };
  }
}
