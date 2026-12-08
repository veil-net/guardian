import { Controller, Get } from '@nestjs/common';
import { CurrentUser, Roles, AnyAccount } from './decorators';
import { RealmAccessService } from './realm-access.service';
import { GuardianRole, REALM_MEMBER, type GuardianPrincipal } from './roles';

@Controller('auth')
export class AuthController {
  constructor(private readonly realmAccess: RealmAccessService) {}

  /**
   * The authenticated principal, as this service understands it.
   *
   * Useful operationally -- it answers "which roles did my token actually carry"
   * without decoding a JWT by hand, which is the first question whenever a
   * brokered role mapping misbehaves. Also returns active sub-realm memberships
   * for `guardian-realm-member` accounts and scopes for service accounts.
   *
   * Requires authentication (the global guard) but no particular role.
   */
  @Get('me')
  @AnyAccount()
  async me(@CurrentUser() user: GuardianPrincipal) {
    const memberships = user.roles.includes(REALM_MEMBER)
      ? await this.realmAccess.membershipsForSubject(user.subject)
      : undefined;

    return {
      subject: user.subject,
      username: user.username,
      email: user.email,
      roles: user.roles,
      kind: user.kind ?? 'human',
      ...(user.kind === 'service'
        ? {
            clientId: user.clientId,
            serviceAccountId: user.serviceAccountId,
            scopes: user.scopes ?? [],
            realmScope: user.realmScope,
          }
        : {}),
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
