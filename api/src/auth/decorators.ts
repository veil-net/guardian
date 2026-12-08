import {
  SetMetadata,
  createParamDecorator,
  type ExecutionContext,
} from '@nestjs/common';
import type { Permission } from './permissions';
import type { GuardianPrincipal, PrincipalRole } from './roles';

export const IS_PUBLIC_KEY = 'guardian:isPublic';
export const REQUIRED_PERMISSIONS_KEY = 'guardian:requiredPermissions';
export const REQUIRED_ROLES_KEY = 'guardian:requiredRoles';
export const ALLOW_ROLES_KEY = 'guardian:allowRoles';
export const HUMAN_ONLY_KEY = 'guardian:humanOnly';
export const DENY_USER_ONLY_KEY = 'guardian:denyUserOnly';
export const ANY_ACCOUNT_KEY = 'guardian:anyAccount';

/**
 * Exempts a route from authentication.
 *
 * Authentication is on by default via a global guard, so this is the only way
 * to reach a handler unauthenticated. That direction matters: a missing
 * `@Public()` fails closed with a 401, whereas an opt-in scheme fails open on
 * any route someone forgot to decorate.
 */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

/**
 * Requires at least one permission from the RBAC resource catalogue
 * (`<resource>:read` or `<resource>:write`; `write` implies `read`).
 *
 * Applies uniformly to human roles (resolved through `ROLE_PERMISSIONS`) and
 * service accounts (checked against `SERVICE_ACCOUNT_PERMISSIONS` + live
 * scopes). Combine with `@HumanOnly()` when a route on a shared resource is
 * restricted to human operators, or `@AllowRoles(...)` for explicit role
 * exceptions (e.g. `EXTERNAL_AUDITOR` workspace reads or `User` owned-node
 * manifests).
 */
export const RequirePermission = (...permissions: Permission[]) =>
  SetMetadata(REQUIRED_PERMISSIONS_KEY, permissions);

/**
 * Requires one of the named Keycloak realm roles directly (human-only).
 *
 * Used only for role-specific routes outside the resource catalogue such as
 * external-auditor-only workspace actions and `/auth/admin-check`.
 */
export const Roles = (...roles: PrincipalRole[]) =>
  SetMetadata(REQUIRED_ROLES_KEY, roles);

/**
 * Additive role allowance on a `@RequirePermission(...)` route (human-only),
 * e.g. admitting `EXTERNAL_AUDITOR` on workspace reads or `GuardianRole.User`
 * on owned-node manifests and blocks.
 */
export const AllowRoles = (...roles: PrincipalRole[]) =>
  SetMetadata(ALLOW_ROLES_KEY, roles);

/** Denies service accounts on a `@RequirePermission(...)` route. */
export const HumanOnly = () => SetMetadata(HUMAN_ONLY_KEY, true);

/** Denies human accounts that hold only `guardian-user` (no manager/auditor/admin). */
export const DenyUserOnly = () => SetMetadata(DENY_USER_ONLY_KEY, true);

/**
 * A route any signed-in account reaches, external auditors and service accounts
 * included: `/auth/me`, which the console and MCP ask first.
 */
export const AnyAccount = () => SetMetadata(ANY_ACCOUNT_KEY, true);

/** Injects the authenticated principal, or a single field from it. */
export const CurrentUser = createParamDecorator(
  (field: keyof GuardianPrincipal | undefined, ctx: ExecutionContext) => {
    const request = ctx
      .switchToHttp()
      .getRequest<{ user?: GuardianPrincipal }>();
    const user = request.user;
    if (!user) return undefined;
    return field ? user[field] : user;
  },
);
