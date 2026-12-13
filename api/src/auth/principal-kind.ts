import { ForbiddenException } from '@nestjs/common';

import { SERVICE_ACCOUNT_ROLE, type GuardianPrincipal } from './roles';

/**
 * Who a write is for, where a route takes both kinds of caller but the
 * service decides by kind: refused 403 with `why`, which says what the caller
 * should do instead. A route a person alone may call carries `@HumanOnly()`.
 */

/**
 * Whether the caller is a service account: by its kind, or by the role its
 * token carries (`RealmAccessService.isServiceAccount` and `RolesGuard` test
 * the same).
 */
export function isServiceAccount(who: GuardianPrincipal): boolean {
  return who.kind === 'service' || who.roles.includes(SERVICE_ACCOUNT_ROLE);
}

/** The caller's service account id: refused unless it is a service account's. */
export function serviceAccountOf(who: GuardianPrincipal, why: string): string {
  if (who.kind !== 'service' || !who.serviceAccountId) {
    throw new ForbiddenException(why);
  }
  return who.serviceAccountId;
}

/** Refused unless the caller is a service account. */
export function serviceOnly(who: GuardianPrincipal, why: string): void {
  if (who.kind !== 'service') throw new ForbiddenException(why);
}

/** Refused unless the caller is a person. */
export function personOnly(who: GuardianPrincipal, why: string): void {
  if (who.kind === 'service') throw new ForbiddenException(why);
}
