import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, eq, gt, isNull } from 'drizzle-orm';

import { DRIZZLE, type Database } from '../database/database.module';
import {
  realmMembers,
  realms,
  serviceAccountRealms,
  type RealmMemberAccess,
} from '../database/schema';
import {
  onTheLadder,
  REALM_MEMBER,
  SERVICE_ACCOUNT_ROLE,
  type GuardianPrincipal,
} from './roles';

export interface UserRealmMembership {
  realmId: string;
  realmName: string;
  access: RealmMemberAccess;
}

/**
 * Single enforcement point for overlay realm visibility and access across:
 *   1. Human operators on the four-tier ladder (unrestricted across all realms)
 *   2. Scoped `guardian-realm-member` humans (active `realm_members` rows on
 *      sub-realms `depth > 0` only, enforcing `viewer` vs `operator`)
 *   3. Service accounts (`all` | `specific` via `service_account_realms` |
 *      `own-created` via `realms.createdBy === user.subject && depth > 0`)
 *
 * Out-of-scope realm IDs always answer `404 NotFoundException` (matching
 * `WorkspaceService`), preventing UUID enumeration of other realms.
 */
@Injectable()
export class RealmAccessService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  isServiceAccount(user: GuardianPrincipal): boolean {
    return user.kind === 'service' || user.roles.includes(SERVICE_ACCOUNT_ROLE);
  }

  isScopedMember(user: GuardianPrincipal): boolean {
    return (
      !this.isServiceAccount(user) &&
      !onTheLadder(user.roles) &&
      user.roles.includes(REALM_MEMBER)
    );
  }

  /**
   * Ensures deployment-wide routes (PKI, global audit, cross-realm reports)
   * are reachable only by human operators on the ladder or service accounts
   * explicitly granted `realmScope === 'all'`.
   */
  assertAllRealms(
    user: GuardianPrincipal,
    message = 'Deployment-wide access requires realmScope "all".',
  ): void {
    if (this.isServiceAccount(user)) {
      if (user.realmScope !== 'all') throw new ForbiddenException(message);
      return;
    }
    if (!onTheLadder(user.roles)) {
      throw new ForbiddenException(message);
    }
  }

  /**
   * Returns `null` when the caller may list all realms, or the explicit list
   * of overlay realm UUIDs visible to them.
   */
  async readableRealmIds(user: GuardianPrincipal): Promise<string[] | null> {
    if (this.isServiceAccount(user)) {
      if (user.realmScope === 'all') return null;
      if (user.realmScope === 'specific') {
        if (!user.serviceAccountId) return [];
        const rows = await this.db
          .select({ realmId: serviceAccountRealms.realmId })
          .from(serviceAccountRealms)
          .innerJoin(realms, eq(realms.id, serviceAccountRealms.realmId))
          .where(
            and(
              eq(serviceAccountRealms.serviceAccountId, user.serviceAccountId),
              gt(realms.depth, 0),
              eq(realms.status, 'active'),
            ),
          );
        return rows.map((r) => r.realmId);
      }
      if (user.realmScope === 'own-created') {
        const rows = await this.db
          .select({ id: realms.id })
          .from(realms)
          .where(
            and(
              eq(realms.createdBy, user.subject),
              gt(realms.depth, 0),
              eq(realms.status, 'active'),
            ),
          );
        return rows.map((r) => r.id);
      }
      return [];
    }

    if (onTheLadder(user.roles)) return null;

    if (user.roles.includes(REALM_MEMBER)) {
      const rows = await this.db
        .select({ realmId: realmMembers.realmId })
        .from(realmMembers)
        .innerJoin(realms, eq(realms.id, realmMembers.realmId))
        .where(
          and(
            eq(realmMembers.subject, user.subject),
            isNull(realmMembers.removedAt),
            gt(realms.depth, 0),
            eq(realms.status, 'active'),
          ),
        );
      return rows.map((r) => r.realmId);
    }

    return [];
  }

  /**
   * Verifies `user` may reach `realmId` at the requested access level.
   * Throws `NotFoundException` (404) when the realm is outside the caller's
   * boundary, or `ForbiddenException` (403) when a `viewer` realm member
   * attempts an `operator` action on a realm they can see.
   */
  async assertRealmAccess(
    realmId: string,
    user: GuardianPrincipal,
    requiredAccess: RealmMemberAccess = 'viewer',
  ): Promise<void> {
    if (this.isServiceAccount(user)) {
      if (user.realmScope === 'all') return;
      if (user.realmScope === 'specific') {
        if (!user.serviceAccountId) {
          throw new NotFoundException('Realm not found.');
        }
        const [row] = await this.db
          .select({ realmId: serviceAccountRealms.realmId })
          .from(serviceAccountRealms)
          .innerJoin(realms, eq(realms.id, serviceAccountRealms.realmId))
          .where(
            and(
              eq(serviceAccountRealms.serviceAccountId, user.serviceAccountId),
              eq(serviceAccountRealms.realmId, realmId),
              gt(realms.depth, 0),
              eq(realms.status, 'active'),
            ),
          )
          .limit(1);
        if (!row) throw new NotFoundException('Realm not found.');
        return;
      }
      if (user.realmScope === 'own-created') {
        const [row] = await this.db
          .select({ id: realms.id })
          .from(realms)
          .where(
            and(
              eq(realms.id, realmId),
              eq(realms.createdBy, user.subject),
              gt(realms.depth, 0),
              eq(realms.status, 'active'),
            ),
          )
          .limit(1);
        if (!row) throw new NotFoundException('Realm not found.');
        return;
      }
      throw new NotFoundException('Realm not found.');
    }

    if (onTheLadder(user.roles)) return;

    if (user.roles.includes(REALM_MEMBER)) {
      const [row] = await this.db
        .select({ access: realmMembers.access })
        .from(realmMembers)
        .innerJoin(realms, eq(realms.id, realmMembers.realmId))
        .where(
          and(
            eq(realmMembers.realmId, realmId),
            eq(realmMembers.subject, user.subject),
            isNull(realmMembers.removedAt),
            gt(realms.depth, 0),
            eq(realms.status, 'active'),
          ),
        )
        .limit(1);
      if (!row) throw new NotFoundException('Realm not found.');
      if (requiredAccess === 'operator' && row.access !== 'operator') {
        throw new ForbiddenException(
          'Operator access on this sub-realm is required.',
        );
      }
      return;
    }

    throw new ForbiddenException();
  }

  /** Active sub-realm memberships for a person (used by `/auth/me` and People views). */
  async membershipsForSubject(subject: string): Promise<UserRealmMembership[]> {
    const rows = await this.db
      .select({
        realmId: realmMembers.realmId,
        realmName: realms.name,
        access: realmMembers.access,
      })
      .from(realmMembers)
      .innerJoin(realms, eq(realms.id, realmMembers.realmId))
      .where(
        and(
          eq(realmMembers.subject, subject),
          isNull(realmMembers.removedAt),
          gt(realms.depth, 0),
          eq(realms.status, 'active'),
        ),
      )
      .orderBy(realms.name);
    return rows;
  }
}
