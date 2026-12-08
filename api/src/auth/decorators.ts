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
 * Requires the caller to hold the given Keycloak realm role.
 *
 * **Name the lowest tier that may reach the route, and one of them.** The roles
 * are Keycloak composites — admin contains manager contains auditor contains
 * user — so the token carries the effective set and `@Roles(User)` already
 * admits all four. Listing several is how this was written before the hierarchy
 * existed; doing it now means a route that says three things where it means one,
 * and that will drift.
 *
 * Any-of rather than all-of where more than one is given, which is the right
 * reading for the case that remains: two tiers that are genuinely siblings. A
 * handler needing a conjunction should say so in the handler.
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
