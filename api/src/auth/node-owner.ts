import { ForbiddenException } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';

import { isServiceAccount } from './principal-kind';
import { isUserOnlyRole, type GuardianPrincipal } from './roles';

/**
 * Whose nodes alone the caller reads: a person whose role is user alone
 * reads their own, and nothing of anyone else's in the realms those nodes
 * are in; a person's agent bounded to its owner's nodes (`owned-nodes`)
 * reads its owner's. Null for everyone else, who reads every node of a realm
 * they may read. An agent so bounded that names no owner is refused, never
 * read as unbounded (`JwtStrategy` refuses its token first).
 */
export function nodeOwnerOf(who: GuardianPrincipal): string | null {
  if (isServiceAccount(who)) {
    if (who.realmScope !== 'owned-nodes') return null;
    if (!who.nodeOwner) {
      throw new ForbiddenException('This agent names no owner.');
    }
    return who.nodeOwner;
  }
  return isUserOnlyRole(who.roles) ? who.subject : null;
}

/**
 * The ids of the nodes `owner` owns, as a subquery. Named in full: a select
 * of one table names its own columns bare, and a bare "id" here would be
 * read as that table's.
 */
export function ownedNodeIds(owner: string): SQL {
  return sql`select "nodes"."id" from "nodes" where "nodes"."owner_subject" = ${owner}`;
}
