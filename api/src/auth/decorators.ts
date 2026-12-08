import {
  SetMetadata,
  createParamDecorator,
  type ExecutionContext,
} from '@nestjs/common';
import type {
  GuardianPrincipal,
  PrincipalRole,
  ServiceAccountScope,
} from './roles';

export const IS_PUBLIC_KEY = 'guardian:isPublic';
export const REQUIRED_ROLES_KEY = 'guardian:requiredRoles';
export const REQUIRED_SCOPES_KEY = 'guardian:requiredScopes';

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
 * Requires the caller to hold at least one of the given Keycloak realm roles.
 *
 * The roles form a two-branch Keycloak composite hierarchy under
 * `guardian-admin`: `admin ⊃ manager ⊃ user` and `admin ⊃ auditor` (where
 * `auditor` is standalone and NOT contained in `manager`). Name the lowest
 * role on each branch that may reach the route — e.g. `@Roles(Auditor, Manager)`
 * for routes open to both branches, or `@Roles(Auditor)` for audit-only routes.
 *
 * Any-of rather than all-of where more than one is given. A handler needing a
 * conjunction should say so in the handler.
 */
export const Roles = (...roles: PrincipalRole[]) =>
  SetMetadata(REQUIRED_ROLES_KEY, roles);

export const ANY_ACCOUNT_KEY = 'guardian:anyAccount';

/**
 * A route any signed-in account reaches, the external auditor's included:
 * `/auth/me`, which the console asks first. Every other route with no
 * `@Roles()` is refused to an account holding no tier of the ladder.
 */
export const AnyAccount = () => SetMetadata(ANY_ACCOUNT_KEY, true);

/**
 * Capability scope(s) that admit a `guardian-service-account` principal to this
 * route (any-of). A route without `@ServiceScope(...)` (and without `@AnyAccount()`)
 * always refuses service accounts with 403.
 */
export const ServiceScope = (...scopes: ServiceAccountScope[]) =>
  SetMetadata(REQUIRED_SCOPES_KEY, scopes);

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
