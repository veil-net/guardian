import { ForbiddenException } from '@nestjs/common';

import type { GuardianPrincipal } from './roles';

/**
 * Who a write is for, where a route takes both kinds of caller but the
 * service decides by kind: refused 403 with `why`, which says what the caller
 * should do instead. A route a person alone may call carries `@HumanOnly()`.
 */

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
