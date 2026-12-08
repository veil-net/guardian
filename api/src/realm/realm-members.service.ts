import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, eq, isNull, ne } from 'drizzle-orm';

import { AccountsService } from '../accounts/accounts.service';
import { GuardianRole } from '../auth/roles';
import type { Actor } from '../common/actor';
import { Turns } from '../common/turns';
import {
  DRIZZLE,
  pgErrorCode,
  UNIQUE_VIOLATION,
  type Database,
} from '../database/database.module';
import {
  accountRealmScopes,
  realmMembers,
  realms,
  type RealmMemberAccess,
  type RealmMemberRow,
} from '../database/schema';
import {
  toRealmMemberView,
  type ProvisionScopedAccountDto,
  type ProvisionedScopedAccountView,
  type RealmMemberView,
} from './realm-members.dto';

/**
 * Manages scoped `guardian-manager` allocations (`realm_members`) and scoped
 * standalone manager accounts on overlay sub-realms (`depth > 0`).
 *
 * Root/genesis realms (`depth === 0`) never accept scoped allocations: genesis
 * nodes bootstrap the whole tree and belong exclusively to all-realms operators.
 */
@Injectable()
export class RealmMembersService {
  private readonly changes = new Turns();

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly accounts: AccountsService,
  ) {}

  async list(realmId: string): Promise<RealmMemberView[]> {
    await this.requireSubRealm(realmId, false);
    const rows = await this.db
      .select()
      .from(realmMembers)
      .where(
        and(eq(realmMembers.realmId, realmId), isNull(realmMembers.removedAt)),
      )
      .orderBy(asc(realmMembers.username));
    return rows.map(toRealmMemberView);
  }

  async add(
    realmId: string,
    input: { subject: string; access: RealmMemberAccess },
    actor: Actor,
  ): Promise<RealmMemberView> {
    return this.changes.run(async () => {
      await this.requireSubRealm(realmId, true);

      const account = await this.accounts.one(input.subject, actor.subject);
      if (
        account.role !== GuardianRole.Manager ||
        account.externalAuditor ||
        account.protected !== null
      ) {
        throw new ConflictException(
          'Target account must be an unmanaged guardian-manager account (no admin, external-auditor, or protected role) to be allocated to a sub-realm.',
        );
      }

      const [existing] = await this.db
        .select({ id: realmMembers.id })
        .from(realmMembers)
        .where(
          and(
            eq(realmMembers.realmId, realmId),
            eq(realmMembers.subject, input.subject),
            isNull(realmMembers.removedAt),
          ),
        )
        .limit(1);
      if (existing) {
        throw new ConflictException(
          `${account.username} is already allocated to this sub-realm.`,
        );
      }

      try {
        const row = await this.db.transaction(async (tx) => {
          await tx
            .insert(accountRealmScopes)
            .values({
              subject: account.id,
              realmScope: 'specific',
              updatedBySubject: actor.subject,
              updatedByUsername: actor.username,
              updatedAt: new Date(),
            })
            .onConflictDoUpdate({
              target: accountRealmScopes.subject,
              set: {
                realmScope: 'specific',
                updatedBySubject: actor.subject,
                updatedByUsername: actor.username,
                updatedAt: new Date(),
              },
            });
          const [inserted] = await tx
            .insert(realmMembers)
            .values({
              realmId,
              subject: account.id,
              username: account.username,
              access: input.access,
              addedBySubject: actor.subject,
              addedByUsername: actor.username,
            })
            .returning();
          return inserted;
        });

        return toRealmMemberView(row);
      } catch (error) {
        if (pgErrorCode(error) === UNIQUE_VIOLATION) {
          throw new ConflictException(
            `${account.username} is already allocated to this sub-realm.`,
          );
        }
        throw error;
      }
    });
  }

  async updateAccess(
    realmId: string,
    subject: string,
    access: RealmMemberAccess,
  ): Promise<RealmMemberView> {
    return this.changes.run(async () => {
      await this.requireSubRealm(realmId, true);

      const [updated] = await this.db
        .update(realmMembers)
        .set({ access })
        .where(
          and(
            eq(realmMembers.realmId, realmId),
            eq(realmMembers.subject, subject),
            isNull(realmMembers.removedAt),
          ),
        )
        .returning();

      if (!updated) {
        throw new NotFoundException('Realm member not found.');
      }
      return toRealmMemberView(updated);
    });
  }

  async remove(realmId: string, subject: string, actor: Actor): Promise<void> {
    await this.changes.run(() => this.removeUnlocked(realmId, subject, actor));
  }

  private async removeUnlocked(
    realmId: string,
    subject: string,
    actor: Actor,
    allowAlreadyRemoved = false,
  ): Promise<void> {
    await this.requireSubRealm(realmId, false);

    const [updated] = await this.db
      .update(realmMembers)
      .set({
        removedAt: new Date(),
        removedBySubject: actor.subject,
        removedByUsername: actor.username,
      })
      .where(
        and(
          eq(realmMembers.realmId, realmId),
          eq(realmMembers.subject, subject),
          isNull(realmMembers.removedAt),
        ),
      )
      .returning({ id: realmMembers.id });

    if (!updated && !allowAlreadyRemoved) {
      throw new NotFoundException('Realm member not found.');
    }
  }

  /**
   * Atomically creates a standalone `guardian-manager` Keycloak user locked to
   * `realmScope = 'specific'` and allocates them to `realmId`. If the DB insert
   * fails, removes the freshly created Keycloak user so no orphan account is
   * left behind.
   */
  async provisionAccount(
    realmId: string,
    body: ProvisionScopedAccountDto,
    actor: Actor,
  ): Promise<ProvisionedScopedAccountView> {
    return this.changes.run(async () => {
      await this.requireSubRealm(realmId, true);

      const created = await this.accounts.create(
        {
          username: body.username,
          firstName: body.firstName,
          lastName: body.lastName,
          email: body.email,
          role: GuardianRole.Manager,
        },
        actor,
      );

      try {
        const row = await this.db.transaction(async (tx) => {
          await tx
            .insert(accountRealmScopes)
            .values({
              subject: created.account.id,
              realmScope: 'specific',
              updatedBySubject: actor.subject,
              updatedByUsername: actor.username,
              updatedAt: new Date(),
            })
            .onConflictDoUpdate({
              target: accountRealmScopes.subject,
              set: {
                realmScope: 'specific',
                updatedBySubject: actor.subject,
                updatedByUsername: actor.username,
                updatedAt: new Date(),
              },
            });
          const [inserted] = await tx
            .insert(realmMembers)
            .values({
              realmId,
              subject: created.account.id,
              username: created.account.username,
              access: body.access ?? 'operator',
              addedBySubject: actor.subject,
              addedByUsername: actor.username,
            })
            .returning();
          return inserted;
        });

        return {
          member: toRealmMemberView(row),
          temporaryPassword: created.temporaryPassword,
        };
      } catch (error) {
        await this.accounts.rollbackCreatedUser(created.account.id);
        throw error;
      }
    });
  }

  async resetScopedAccountPassword(
    realmId: string,
    subject: string,
    actor: Actor,
  ): Promise<{ temporaryPassword: string }> {
    return this.changes.run(async () => {
      await this.requireExclusiveScopedAccount(realmId, subject, actor);
      return this.accounts.resetPassword(subject, actor);
    });
  }

  async setScopedAccountEnabled(
    realmId: string,
    subject: string,
    enabled: boolean,
    actor: Actor,
  ): Promise<{ subject: string; enabled: boolean }> {
    return this.changes.run(async () => {
      await this.requireExclusiveScopedAccount(realmId, subject, actor);
      const updated = await this.accounts.update(subject, { enabled }, actor);
      return { subject: updated.id, enabled: updated.enabled };
    });
  }

  async deleteScopedAccount(
    realmId: string,
    subject: string,
    actor: Actor,
  ): Promise<void> {
    await this.changes.run(async () => {
      await this.requireExclusiveScopedAccount(realmId, subject, actor);
      // Delete in Keycloak first so a refusal (e.g. active nodes owned,
      // brokered mode, or Keycloak outage) leaves membership intact for retry.
      // AccountsService.remove() closes active realm_members rows as well, so
      // tolerate the membership already being marked removed here.
      await this.accounts.remove(subject, actor);
      await this.removeUnlocked(realmId, subject, actor, true);
    });
  }

  private async requireSubRealm(
    realmId: string,
    mustBeActive: boolean,
  ): Promise<void> {
    const [realm] = await this.db
      .select({ id: realms.id, depth: realms.depth, status: realms.status })
      .from(realms)
      .where(eq(realms.id, realmId))
      .limit(1);

    if (!realm) throw new NotFoundException('Realm not found.');
    if (realm.depth === 0) {
      throw new BadRequestException(
        'Scoped realm members can only be assigned to sub-realms, never the root guardian realm.',
      );
    }
    if (mustBeActive && realm.status !== 'active') {
      throw new ConflictException(
        'Cannot modify members on an archived sub-realm.',
      );
    }
  }

  /**
   * Guards scoped-account lifecycle actions (password reset, enable/disable,
   * delete) invoked under `/realms/:realmId/members/:subject/*`:
   *   1. `subject` must be an active member of `realmId`
   *   2. `subject` must hold `guardian-manager` with `realmScope = 'specific'`
   *   3. `subject` must have NO active memberships in any other sub-realm
   */
  private async requireExclusiveScopedAccount(
    realmId: string,
    subject: string,
    actor: Actor,
  ): Promise<RealmMemberRow> {
    await this.requireSubRealm(realmId, false);

    const [membership] = await this.db
      .select()
      .from(realmMembers)
      .where(
        and(
          eq(realmMembers.realmId, realmId),
          eq(realmMembers.subject, subject),
          isNull(realmMembers.removedAt),
        ),
      )
      .limit(1);
    if (!membership) {
      throw new NotFoundException('Realm member not found.');
    }

    const [other] = await this.db
      .select({ id: realmMembers.id })
      .from(realmMembers)
      .where(
        and(
          eq(realmMembers.subject, subject),
          ne(realmMembers.realmId, realmId),
          isNull(realmMembers.removedAt),
        ),
      )
      .limit(1);
    if (other) {
      throw new ConflictException(
        `${membership.username} belongs to other sub-realms as well; manage the account globally instead.`,
      );
    }

    const account = await this.accounts.one(subject, actor.subject);
    if (
      account.role !== GuardianRole.Manager ||
      account.realmScope !== 'specific' ||
      account.externalAuditor ||
      account.protected !== null
    ) {
      throw new ConflictException(
        'Target account is not an exclusive sub-realm-scoped guardian-manager account.',
      );
    }

    return membership;
  }
}
