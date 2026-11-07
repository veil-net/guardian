import { Controller, Get } from '@nestjs/common';
import { CurrentUser, Roles, AnyAccount } from './decorators';
import { GuardianRole, type GuardianPrincipal } from './roles';

@Controller('auth')
export class AuthController {
  /**
   * The authenticated principal, as this service understands it.
   *
   * Useful operationally -- it answers "which roles did my token actually carry"
   * without decoding a JWT by hand, which is the first question whenever a
   * brokered role mapping misbehaves.
   *
   * Requires authentication (the global guard) but no particular role.
   */
  @Get('me')
  @AnyAccount()
  me(@CurrentUser() user: GuardianPrincipal) {
    return {
      subject: user.subject,
      username: user.username,
      email: user.email,
      roles: user.roles,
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
