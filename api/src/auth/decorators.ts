import {
  SetMetadata,
  createParamDecorator,
  type ExecutionContext,
} from '@nestjs/common';
import type { GuardianPrincipal, GuardianRole } from './roles';

export const IS_PUBLIC_KEY = 'guardian:isPublic';
export const REQUIRED_ROLES_KEY = 'guardian:requiredRoles';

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
 * Requires the caller to hold at least one of the given roles.
 *
 * Any-of rather than all-of: `guardian-admin` should not have to also carry
 * `guardian-operator` to use an operator route. Where a handler genuinely needs
 * a conjunction, express it in the handler rather than overloading this.
 */
export const Roles = (...roles: GuardianRole[]) =>
  SetMetadata(REQUIRED_ROLES_KEY, roles);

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
