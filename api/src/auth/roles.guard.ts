import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { isServiceAccount } from './principal-kind';
import {
  ALLOW_ROLES_KEY,
  ANY_ACCOUNT_KEY,
  DENY_USER_ONLY_KEY,
  HUMAN_ONLY_KEY,
  IS_PUBLIC_KEY,
  REQUIRED_PERMISSIONS_KEY,
  REQUIRED_ROLES_KEY,
} from './decorators';
import {
  hasPermission,
  isServiceAccountPermission,
  resolveHumanPermissions,
  type Permission,
} from './permissions';
import {
  isUserOnlyRole,
  onTheLadder,
  type GuardianPrincipal,
  type PrincipalRole,
} from './roles';

/**
 * Enforces RBAC permissions (`@RequirePermission(...)`) and explicit role
 * guards (`@Roles(...)`, `@AllowRoles(...)`, `@HumanOnly()`, `@DenyUserOnly()`)
 * against the authoritative resource catalogue in `permissions.ts`.
 *
 * Registered as an `APP_GUARD` *after* JwtAuthGuard, so by the time this runs
 * the request either carries a validated principal or was already rejected.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  private readonly logger = new Logger(RolesGuard.name);

  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    const isPublic = this.reflector.getAllAndOverride<boolean>(
      IS_PUBLIC_KEY,
      targets,
    );
    if (isPublic) return true;

    const anyAccount = this.reflector.getAllAndOverride<boolean>(
      ANY_ACCOUNT_KEY,
      targets,
    );
    const humanOnly = this.reflector.getAllAndOverride<boolean>(
      HUMAN_ONLY_KEY,
      targets,
    );
    const denyUserOnly = this.reflector.getAllAndOverride<boolean>(
      DENY_USER_ONLY_KEY,
      targets,
    );
    const requiredPermissions = this.reflector.getAllAndOverride<Permission[]>(
      REQUIRED_PERMISSIONS_KEY,
      targets,
    );
    const requiredRoles = this.reflector.getAllAndOverride<PrincipalRole[]>(
      REQUIRED_ROLES_KEY,
      targets,
    );
    const allowRoles = this.reflector.getAllAndOverride<PrincipalRole[]>(
      ALLOW_ROLES_KEY,
      targets,
    );

    const request = context.switchToHttp().getRequest<{
      user?: GuardianPrincipal;
      method?: string;
      url?: string;
    }>();
    const user = request.user;

    if (!user) {
      this.logger.error(
        'RolesGuard ran without an authenticated principal; check APP_GUARD order',
      );
      throw new ForbiddenException();
    }

    if (anyAccount) return true;

    // Service accounts never sit on the human role ladder: they reach only
    // `@AnyAccount()` routes and non-`@HumanOnly()` routes declaring a
    // service-account-grantable `@RequirePermission(...)`. Everything else
    // fails closed with 403.
    if (isServiceAccount(user)) {
      const held = (user.scopes ?? []).filter((s) =>
        isServiceAccountPermission(s),
      );
      const heldSet = new Set<string>(held);
      // A person's agent bounded to its owner's nodes reads as its owner, a
      // user, does: a route that refuses a user refuses it.
      const asUser = denyUserOnly && user.realmScope === 'owned-nodes';
      if (
        !humanOnly &&
        !asUser &&
        requiredPermissions &&
        requiredPermissions.length > 0 &&
        requiredPermissions.some(
          (perm) =>
            isServiceAccountPermission(perm) && hasPermission(heldSet, perm),
        )
      ) {
        return true;
      }
      this.logger.warn(
        `Authorisation denied for service account ${user.clientId ?? user.subject} ` +
          `on ${request.method ?? '?'} ${request.url ?? '?'}: ` +
          `holds [${held.join(', ') || 'none'}], needs one of [${(requiredPermissions ?? []).join(', ') || 'none'}]`,
      );
      throw new ForbiddenException();
    }

    if (denyUserOnly && isUserOnlyRole(user.roles)) {
      this.logger.warn(
        `Authorisation denied for ${user.subject} (${user.username ?? 'unknown'}) ` +
          `on ${request.method ?? '?'} ${request.url ?? '?'}: user-only role denied`,
      );
      throw new ForbiddenException();
    }

    if (
      allowRoles &&
      allowRoles.length > 0 &&
      allowRoles.some((role) => user.roles.includes(role))
    ) {
      return true;
    }

    if (requiredPermissions && requiredPermissions.length > 0) {
      const held = new Set<string>(resolveHumanPermissions(user.roles));
      if (requiredPermissions.some((perm) => hasPermission(held, perm))) {
        return true;
      }
      this.logger.warn(
        `Authorisation denied for ${user.subject} (${user.username ?? 'unknown'}) ` +
          `on ${request.method ?? '?'} ${request.url ?? '?'}: ` +
          `roles [${user.roles.join(', ') || 'none'}], needs one of [${requiredPermissions.join(', ')}]`,
      );
      throw new ForbiddenException();
    }

    if (requiredRoles && requiredRoles.length > 0) {
      if (requiredRoles.some((role) => user.roles.includes(role))) {
        return true;
      }
      this.logger.warn(
        `Authorisation denied for ${user.subject} (${user.username ?? 'unknown'}) ` +
          `on ${request.method ?? '?'} ${request.url ?? '?'}: ` +
          `holds [${user.roles.join(', ') || 'none'}], needs one of [${requiredRoles.join(', ')}]`,
      );
      throw new ForbiddenException();
    }

    // Undecorated route: any tier of the human ladder; external auditors are
    // refused unless named explicitly.
    if (onTheLadder(user.roles)) return true;
    this.logger.warn(
      `Authorisation denied for ${user.subject} (${user.username ?? 'unknown'}) ` +
        `on ${request.method ?? '?'} ${request.url ?? '?'}: holds no tier of the ladder`,
    );
    throw new ForbiddenException();
  }
}
