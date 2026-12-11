import type { Actor } from '../common/actor';
import type { Database } from './database.module';
import { accountRealmScopes, type AccountRealmScope } from './schema';

/**
 * Upserts a human `guardian-manager` account's realm scope inside the caller's
 * transaction (or direct database handle). Shared by `AccountsService` and
 * `RealmMembersService` so both maintain the identical conflict and audit columns.
 */
export async function setAccountRealmScope(
  tx: Pick<Database, 'insert'>,
  subject: string,
  realmScope: AccountRealmScope,
  actor: Actor,
  updatedAt: Date = new Date(),
): Promise<void> {
  await tx
    .insert(accountRealmScopes)
    .values({
      subject,
      realmScope,
      updatedBySubject: actor.subject,
      updatedByUsername: actor.username,
      updatedAt,
    })
    .onConflictDoUpdate({
      target: accountRealmScopes.subject,
      set: {
        realmScope,
        updatedBySubject: actor.subject,
        updatedByUsername: actor.username,
        updatedAt,
      },
    });
}
