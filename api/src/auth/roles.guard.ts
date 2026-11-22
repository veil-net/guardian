import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  ANY_ACCOUNT_KEY,
  IS_PUBLIC_KEY,
  REQUIRED_ROLES_KEY,
} from './decorators';
import {
  onTheLadder,
  type GuardianPrincipal,
  type PrincipalRole,
} from './roles';

/**
 * Enforces role requirements declared with `@Roles(...)`.
 *
 * Registered as an `APP_GUARD` *after* JwtAuthGuard, so by the time this runs
 * the request either carries a validated principal or was already rejected.
 *
 * A route with no `@Roles()` requires authentication but no particular role.
 * That is intentional: role requirements are a per-route authorisation decision
 * and inventing a default here would either over-restrict every new route or
 * quietly under-restrict the sensitive ones.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  private readonly logger = new Logger(RolesGuard.name);

  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const required = this.reflector.getAllAndOverride<PrincipalRole[]>(
      REQUIRED_ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );
    const anyAccount = this.reflector.getAllAndOverride<boolean>(
      ANY_ACCOUNT_KEY,
      [context.getHandler(), context.getClass()],
    );

    const request = context.switchToHttp().getRequest<{
      user?: GuardianPrincipal;
      method?: string;
      url?: string;
    }>();
    const user = request.user;

    if (!user) {
      // Only reachable if this guard is somehow ordered before authentication.
      // Failing closed beats assuming the pipeline is wired correctly.
      this.logger.error(
        'RolesGuard ran without an authenticated principal; check APP_GUARD order',
      );
      throw new ForbiddenException();
    }

    if (!required || required.length === 0) {
      // No role named: any tier of the ladder. An account holding none -- an
      // external auditor -- reaches only what names its role, and /auth/me.
      if (anyAccount || onTheLadder(user.roles)) return true;
      this.logger.warn(
        `Authorisation denied for ${user.subject} (${user.username ?? 'unknown'}) ` +
          `on ${request.method ?? '?'} ${request.url ?? '?'}: holds no tier of the ladder`,
      );
      throw new ForbiddenException();
    }

    const granted = required.some((role) => user.roles.includes(role));

    if (!granted) {
      // AC-3 / AU-2: a denied authorisation decision is auditable, and unlike
      // the 401 path the subject is already known, so it is recorded.
      this.logger.warn(
        `Authorisation denied for ${user.subject} (${user.username ?? 'unknown'}) ` +
          `on ${request.method ?? '?'} ${request.url ?? '?'}: ` +
          `holds [${user.roles.join(', ') || 'none'}], needs one of [${required.join(', ')}]`,
      );
      throw new ForbiddenException();
    }

    return true;
  }
}
