import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, eq, gt, inArray, isNull, ne } from 'drizzle-orm';

import { DRIZZLE, type Database } from '../database/database.module';
import { delegablePermissions } from './permissions';
import { nodeOwnerOf } from './node-owner';
import { isServiceAccount } from './principal-kind';
import {
  accountRealmScopes,
  nodes,
  realmMembers,
  realms,
  serviceAccountRealms,
  serviceAccounts,
  type AccountRealmScope,
  type RealmMemberAccess,
} from '../database/schema';
import {
  isAdminRole,
  GuardianRole,
  isAuditorOnlyRole,
  isManagerRole,
  isUserOnlyRole,
  onTheLadder,
  type GuardianPrincipal,
} from './roles';

/** What bounds a service account: its realms, its privileges, and whose AI agent it is, if anyone's. */
export interface BoundedServiceAccount {
  realmScope: string;
  realmIds: readonly string[];
  scopes: readonly string[];
  /** The person whose agent it is: theirs or an admin's alone to manage. */
  agentOwner?: string | null;
}

export interface UserRealmMembership {
  realmId: string;
  realmName: string;
  access: RealmMemberAccess;
}

export type HumanRealmScope = 'all' | 'specific' | 'owned-nodes' | 'none';

/**
 * Single authoritative resource-scoping engine for overlay realms and nodes.
 *
 * Resolves every principal onto two orthogonal boundaries:
 *   - **Realm scope**:
 *     - `guardian-admin`, `guardian-auditor`, `guardian-manager (scope=all)`,
 *       and `service-account (realmScope=all)` -> all realms (`null`)
 *     - `guardian-manager (scope=specific)` -> active allocated sub-realms
 *       (`depth > 0`, `status = 'active'`) in `realm_members` (404 outside)
 *     - `guardian-user` -> active realms where the user owns >= 1 node
 *       (`nodes.owner_subject = subject`) (404 outside)
 *     - `service-account (specific | own-created)` -> active sub-realms in
 *       `service_account_realms` or minted by `subject` (404 outside)
 *     - `service-account (owned-nodes)`, a person's agent -> the active realms
 *       where its owner owns a node (404 outside)
 *   - **Node scope**:
 *     - `guardian-user` -> strictly `nodes.owner_subject = subject` (404 on
 *       unowned nodes), and so its agent bounded to its nodes, by its owner's
 *     - all other authorized principals -> all nodes in their accessible realms
 */
@Injectable()
export class RealmAccessService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  isServiceAccount(user: GuardianPrincipal): boolean {
    return isServiceAccount(user);
  }

  isAdmin(user: GuardianPrincipal): boolean {
    return !this.isServiceAccount(user) && isAdminRole(user.roles);
  }

  isAuditorOnly(user: GuardianPrincipal): boolean {
    return !this.isServiceAccount(user) && isAuditorOnlyRole(user.roles);
  }

  isUserOnly(user: GuardianPrincipal): boolean {
    return !this.isServiceAccount(user) && isUserOnlyRole(user.roles);
  }

  /**
   * Whether a person reads everyone's records whole: an admin, or anyone
   * holding the auditor role, a manager who is an auditor too included (what
   * they change is still a manager's). Never a service account.
   */
  readsEveryone(user: GuardianPrincipal): boolean {
    return (
      !this.isServiceAccount(user) &&
      (isAdminRole(user.roles) || user.roles.includes(GuardianRole.Auditor))
    );
  }

  /**
   * Returns `'specific'` when a non-admin `guardian-manager` has been explicitly
   * locked to allocated sub-realms in `account_realm_scopes`; `'all'` otherwise.
   */
  async managerRealmScope(user: GuardianPrincipal): Promise<AccountRealmScope> {
    if (this.isServiceAccount(user) || this.isAdmin(user)) return 'all';
    if (!isManagerRole(user.roles)) return 'all';
    const [row] = await this.db
      .select({ realmScope: accountRealmScopes.realmScope })
      .from(accountRealmScopes)
      .where(eq(accountRealmScopes.subject, user.subject))
      .limit(1);
    return row?.realmScope === 'specific' ? 'specific' : 'all';
  }

  async isScopedManager(user: GuardianPrincipal): Promise<boolean> {
    return (await this.managerRealmScope(user)) === 'specific';
  }

  /** Effective realm-scope descriptor for `/auth/me` on human accounts. */
  async humanRealmScope(user: GuardianPrincipal): Promise<HumanRealmScope> {
    if (this.isAdmin(user) || this.isAuditorOnly(user)) return 'all';
    if (isManagerRole(user.roles)) return this.managerRealmScope(user);
    if (this.isUserOnly(user)) return 'owned-nodes';
    return 'none';
  }

  /**
   * Whose nodes alone the caller reads (`nodeOwnerOf`): a `guardian-user`'s
   * own, or the owner's for their agent bounded to them; `null` when all
   * nodes in accessible realms are visible.
   */
  ownedNodeFilter(user: GuardianPrincipal): string | null {
    return nodeOwnerOf(user);
  }

  /**
   * What describes the whole stack, the Audit product's records and reports,
   * read by whoever's role reads it: every manager (Q5), an auditor, an
   * admin. A service account still needs every realm; anyone else, none.
   */
  assertStackReader(
    user: GuardianPrincipal,
    message = 'Deployment-wide records require access to all realms.',
  ): Promise<void> {
    const reads = this.isServiceAccount(user)
      ? user.realmScope === 'all'
      : onTheLadder(user.roles) && !this.isUserOnly(user);
    return reads
      ? Promise.resolve()
      : Promise.reject(new ForbiddenException(message));
  }

  /**
   * Ensures deployment-wide routes (cross-realm reports, the compliance
   * writes) are reachable only by principals with all-realms access
   * (`admin`, `auditor`, `all`-realms `manager`, or `realmScope === 'all'` SA).
   *
   * When `purpose === 'read'` (the default), a dual-role scoped `manager` +
   * `auditor` is allowed (`readsEveryone`), matching `readableRealmIds` and
   * `assertRealmAccess(..., 'viewer')`. Write routes pass `purpose = 'write'`
   * so a scoped `manager` + `auditor` stays blocked from deployment-wide writes.
   */
  async assertAllRealms(
    user: GuardianPrincipal,
    message = 'Deployment-wide access requires access to all realms.',
    purpose: 'read' | 'write' = 'read',
  ): Promise<void> {
    await this.assertStackReader(user, message);
    if (
      !this.isServiceAccount(user) &&
      !(purpose === 'read' && this.readsEveryone(user)) &&
      (await this.isScopedManager(user))
    ) {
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
      if (user.realmScope === 'owned-nodes') {
        return this.realmsOfNodesOwnedBy(nodeOwnerOf(user)!);
      }
      return [];
    }

    if (this.readsEveryone(user)) return null;

    if (isManagerRole(user.roles)) {
      if ((await this.managerRealmScope(user)) === 'all') return null;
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

    if (this.isUserOnly(user)) return this.realmsOfNodesOwnedBy(user.subject);

    return [];
  }

  /**
   * The active realms where `owner` owns a node; with `running`, an active
   * node (where their agent hunts), else any (what they read).
   */
  async realmsOfNodesOwnedBy(
    owner: string,
    running = false,
  ): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({ realmId: nodes.realmId })
      .from(nodes)
      .innerJoin(realms, eq(realms.id, nodes.realmId))
      .where(
        and(
          eq(nodes.ownerSubject, owner),
          eq(realms.status, 'active'),
          running ? eq(nodes.status, 'active') : undefined,
        ),
      );
    return rows.map((r) => r.realmId);
  }

  /** One of `owner`'s nodes in `realmId`, or none: `nodeId` that one, when given. */
  private async ownsNodeIn(
    realmId: string,
    owner: string,
    nodeId?: string,
  ): Promise<boolean> {
    const [owned] = await this.db
      .select({ id: nodes.id })
      .from(nodes)
      .innerJoin(realms, eq(realms.id, nodes.realmId))
      .where(
        and(
          nodeId ? eq(nodes.id, nodeId) : undefined,
          eq(nodes.realmId, realmId),
          eq(nodes.ownerSubject, owner),
          eq(realms.status, 'active'),
        ),
      )
      .limit(1);
    return !!owned;
  }

  /**
   * Verifies `user` may reach `realmId` at the requested access level.
   * Throws `NotFoundException` (404) when the realm is outside the caller's
   * boundary, or `ForbiddenException` (403) when a read-only viewer attempts
   * an operator action on a realm they can see.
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
      // A person's agent bounded to its owner's nodes reaches the realms they
      // are in, its own report an operator's route there; its privileges,
      // never more than its owner's, decide the rest.
      if (user.realmScope === 'owned-nodes') {
        if (!(await this.ownsNodeIn(realmId, nodeOwnerOf(user)!))) {
          throw new NotFoundException('Realm not found.');
        }
        return;
      }
      throw new NotFoundException('Realm not found.');
    }

    if (this.isAdmin(user)) return;

    if (requiredAccess === 'viewer' && this.readsEveryone(user)) return;

    if (this.isAuditorOnly(user)) {
      if (requiredAccess === 'operator') {
        throw new ForbiddenException('Auditor access is read-only.');
      }
      return;
    }

    if (isManagerRole(user.roles)) {
      if ((await this.managerRealmScope(user)) === 'all') return;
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

    if (this.isUserOnly(user)) {
      if (requiredAccess === 'operator') {
        throw new ForbiddenException(
          'Manager access is required for this action.',
        );
      }
      if (!(await this.ownsNodeIn(realmId, user.subject))) {
        throw new NotFoundException('Realm not found.');
      }
      return;
    }

    throw new ForbiddenException();
  }

  /**
   * Verifies `user` may read `nodeId` in `realmId`.
   * For `guardian-user`, and their agent bounded to their nodes, enforces
   * `nodes.owner_subject` = the owner (404 otherwise; a user is refused an
   * operator's action); for all other roles, delegates to `assertRealmAccess`.
   */
  async assertNodeAccess(
    realmId: string,
    nodeId: string,
    user: GuardianPrincipal,
    requiredAccess: RealmMemberAccess = 'viewer',
  ): Promise<void> {
    const owner = nodeOwnerOf(user);
    if (owner) {
      if (this.isUserOnly(user) && requiredAccess === 'operator') {
        throw new ForbiddenException(
          'Manager access is required for this action.',
        );
      }
      if (!(await this.ownsNodeIn(realmId, owner, nodeId))) {
        throw new NotFoundException('Node not found.');
      }
      return;
    }
    await this.assertRealmAccess(realmId, user, requiredAccess);
  }

  /**
   * The realms a person may change things in, as a manager does: `null` for
   * every realm (an admin, or a manager of every realm), the active sub-realms
   * a scoped manager is an operator of (never those they only view), and none
   * for anyone else.
   */
  async operatedRealmIds(user: GuardianPrincipal): Promise<string[] | null> {
    if (this.isAdmin(user)) return null;
    if (this.isServiceAccount(user) || !isManagerRole(user.roles)) return [];
    if ((await this.managerRealmScope(user)) === 'all') return null;
    return (await this.membershipsForSubject(user.subject))
      .filter((m) => m.access === 'operator')
      .map((m) => m.realmId);
  }

  /**
   * Which service accounts a person sees and changes: `null` for an admin,
   * and for reading, anyone who reads everyone (`readsEveryone`); for a
   * manager only those within what they may hand on: the realms they operate
   * (any realm boundary, for a manager of every realm; specific sub-realms
   * they operate otherwise), the privileges their role delegates
   * (`delegablePermissions`), and no other person's AI agent, which is its
   * owner's or an admin's. No one else sees any.
   */
  async serviceAccountBound(
    user: GuardianPrincipal,
    purpose: 'read' | 'write' = 'write',
  ): Promise<((sa: BoundedServiceAccount) => boolean) | null> {
    if (this.isAdmin(user)) return null;
    if (purpose === 'read' && this.readsEveryone(user)) return null;
    if (this.isServiceAccount(user) || !isManagerRole(user.roles)) {
      return () => false;
    }
    const operated = await this.operatedRealmIds(user);
    const operatedSet = operated === null ? null : new Set(operated);
    const held = new Set<string>(delegablePermissions(user.roles));
    return (sa) =>
      (sa.agentOwner == null || sa.agentOwner === user.subject) &&
      sa.scopes.every((s) => held.has(s)) &&
      (operatedSet === null ||
        (sa.realmScope === 'specific' &&
          sa.realmIds.length > 0 &&
          sa.realmIds.every((id) => operatedSet.has(id))));
  }

  /**
   * The people a manager answers for: whoever owns a running node in a realm
   * they operate (`operatedRealmIds`), and whoever owns only revoked ones
   * there while running none elsewhere, so an account left with no running
   * node can still be deleted by someone; whatever their role, which the
   * caller checks. `except`: as though that node were no one's, to ask
   * whether a hand-over leaves its owner among them. `null` for an admin, who
   * answers for everyone; none for anyone else.
   */
  async managedPeople(
    user: GuardianPrincipal,
    except?: string,
  ): Promise<string[] | null> {
    if (this.isAdmin(user)) return null;
    const operated = await this.operatedRealmIds(user);
    if (operated !== null && operated.length === 0) return [];
    const notExcept = except ? ne(nodes.id, except) : undefined;
    const rows = await this.db
      .selectDistinct({
        ownerSubject: nodes.ownerSubject,
        status: nodes.status,
      })
      .from(nodes)
      .innerJoin(realms, eq(realms.id, nodes.realmId))
      .where(
        and(
          eq(realms.status, 'active'),
          operated === null ? undefined : inArray(nodes.realmId, operated),
          notExcept,
        ),
      );
    const active = new Set(
      rows.filter((r) => r.status === 'active').map((r) => r.ownerSubject),
    );
    const running = [...active];
    const revokedOnly = [
      ...new Set(rows.map((r) => r.ownerSubject).filter((s) => !active.has(s))),
    ];
    if (revokedOnly.length === 0) return running;
    const elsewhere = new Set(
      (
        await this.db
          .selectDistinct({ ownerSubject: nodes.ownerSubject })
          .from(nodes)
          .where(
            and(
              inArray(nodes.ownerSubject, revokedOnly),
              eq(nodes.status, 'active'),
              notExcept,
            ),
          )
      ).map((r) => r.ownerSubject),
    );
    return [...running, ...revokedOnly.filter((s) => !elsewhere.has(s))];
  }

  /** Whether this person runs an active node other than `except`, in any realm. */
  async runsNodeBesides(owner: string, except: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: nodes.id })
      .from(nodes)
      .where(
        and(
          eq(nodes.ownerSubject, owner),
          eq(nodes.status, 'active'),
          ne(nodes.id, except),
        ),
      )
      .limit(1);
    return !!row;
  }

  /** Who made a service account, whose rule its hand-overs follow; null when it is gone. */
  async serviceAccountCreator(user: GuardianPrincipal): Promise<string | null> {
    if (!user.serviceAccountId) return null;
    const [row] = await this.db
      .select({ createdBySubject: serviceAccounts.createdBySubject })
      .from(serviceAccounts)
      .where(eq(serviceAccounts.id, user.serviceAccountId))
      .limit(1);
    return row?.createdBySubject ?? null;
  }

  /** Active sub-realm allocations for a scoped manager (used by `/auth/me` and People views). */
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
