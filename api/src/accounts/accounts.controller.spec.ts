import { ForbiddenException, NotFoundException } from '@nestjs/common';

import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import type { RealmAccessService } from '../auth/realm-access.service';
import { AccountsController } from './accounts.controller';
import type { AccountView } from './accounts.dto';
import type { AccountsService } from './accounts.service';

/**
 * People as a manager sees them: only the users who own a node in a realm
 * they operate, and only those they may change; an admin sees and changes
 * everyone, as before.
 */
describe('AccountsController, for a manager', () => {
  const ADMIN: GuardianPrincipal = {
    subject: 'sub-admin',
    username: 'ada',
    roles: [
      GuardianRole.Admin,
      GuardianRole.Manager,
      GuardianRole.Auditor,
      GuardianRole.User,
    ],
  };
  const MANAGER: GuardianPrincipal = {
    subject: 'sub-mgr',
    username: 'mo',
    roles: [GuardianRole.Manager, GuardianRole.User],
  };
  const ACTOR = { subject: MANAGER.subject, username: 'mo', sourceAddr: null };

  const person = (
    id: string,
    role: GuardianRole | null,
    externalAuditor = false,
  ) => ({ id, username: id, role, externalAuditor }) as unknown as AccountView;
  const THEIRS = person('sub-user-1', GuardianRole.User);
  const ELSEWHERE = person('sub-user-2', GuardianRole.User);
  const OTHER_MANAGER = person('sub-mgr-2', GuardianRole.Manager);
  const AUDITOR = person('sub-aud', GuardianRole.Auditor);
  const EVERYONE = [THEIRS, ELSEWHERE, OTHER_MANAGER, AUDITOR];
  /** Whoever owns a node in the manager's realms: their user, another manager, and the manager. */
  const MANAGED = [THEIRS.id, OTHER_MANAGER.id, MANAGER.subject];

  const roleOf = (id: string) =>
    id === MANAGER.subject
      ? GuardianRole.Manager
      : (EVERYONE.find((a) => a.id === id)?.role ?? null);

  const setup = () => {
    const accounts = {
      list: jest
        .fn()
        .mockResolvedValue({ mode: 'standalone', accounts: EVERYONE }),
      one: jest.fn((id: string) => {
        const found = EVERYONE.find((a) => a.id === id);
        return found
          ? Promise.resolve(found)
          : Promise.reject(new NotFoundException('Account not found.'));
      }),
      // The directory, kept to whom `keep` names, by each one's highest role.
      owners: jest.fn(
        (keep?: (id: string, role: GuardianRole | null) => boolean) =>
          Promise.resolve(
            [...EVERYONE.map((a) => a.id), MANAGER.subject]
              .filter((id) => !keep || keep(id, roleOf(id)))
              .map((id) => ({
                id,
                username: id,
                firstName: '',
                lastName: '',
                enabled: true,
              })),
          ),
      ),
      create: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue(THEIRS),
      unlock: jest.fn().mockResolvedValue(THEIRS),
      resetPassword: jest.fn().mockResolvedValue({ temporaryPassword: 'x' }),
      signOut: jest.fn().mockResolvedValue(undefined),
      remove: jest.fn().mockResolvedValue(undefined),
      events: jest.fn().mockResolvedValue({ items: [], next: null }),
    };
    const realmAccess = {
      isServiceAccount: () => false,
      isAdmin: (u: GuardianPrincipal) => u === ADMIN,
      isAuditorOnly: () => false,
      assertAllRealms: jest.fn().mockResolvedValue(undefined),
      managedPeople: jest.fn((u: GuardianPrincipal) =>
        Promise.resolve(u === ADMIN ? null : MANAGED),
      ),
    };
    const controller = new AccountsController(
      accounts as unknown as AccountsService,
      realmAccess as unknown as RealmAccessService,
    );
    return { controller, accounts, realmAccess };
  };

  it('reads the account record of the people they answer for, and of what they did, only', async () => {
    const { controller, accounts } = setup();
    await controller.events({}, MANAGER);
    expect(accounts.events).toHaveBeenCalledWith(expect.anything(), {
      subjects: MANAGED,
      actor: MANAGER.subject,
    });
    await controller.events({}, ADMIN);
    expect(accounts.events).toHaveBeenLastCalledWith(expect.anything(), null);
  });

  it('lists only the users who own a node in a realm they operate', async () => {
    const { controller } = setup();
    expect((await controller.list(MANAGER)).accounts).toEqual([THEIRS]);
    expect((await controller.list(ADMIN)).accounts).toEqual(EVERYONE);
  });

  it('offers as a node’s owner only those users, and themselves', async () => {
    const { controller } = setup();
    expect((await controller.owners(MANAGER)).map((o) => o.id)).toEqual([
      THEIRS.id,
      MANAGER.subject,
    ]);
    expect(await controller.owners(ADMIN)).toHaveLength(EVERYONE.length + 1);
  });

  it('changes, locks, unlocks, resets, signs out and deletes their users, and nobody else, 404 as the list never showed them', async () => {
    const { controller, accounts } = setup();
    const actions = [
      (id: string) => controller.update(id, { enabled: false }, MANAGER, ACTOR),
      (id: string) => controller.unlock(id, MANAGER, ACTOR),
      (id: string) => controller.resetPassword(id, MANAGER, ACTOR),
      (id: string) => controller.signOut(id, MANAGER, ACTOR),
      (id: string) => controller.remove(id, MANAGER, ACTOR),
    ];
    for (const act of actions) {
      await expect(act(THEIRS.id)).resolves.not.toThrow();
      for (const outside of [
        ELSEWHERE.id,
        OTHER_MANAGER.id,
        AUDITOR.id,
        MANAGER.subject,
      ]) {
        await expect(act(outside)).rejects.toThrow(NotFoundException);
      }
    }
    expect(accounts.update).toHaveBeenCalledTimes(1);
    expect(accounts.unlock).toHaveBeenCalledTimes(1);
    expect(accounts.resetPassword).toHaveBeenCalledTimes(1);
    expect(accounts.signOut).toHaveBeenCalledTimes(1);
    expect(accounts.remove).toHaveBeenCalledTimes(1);
  });

  it('never lets a manager give a role or a realm scope, nor make an account apart from its node', async () => {
    const { controller, accounts } = setup();
    await expect(
      controller.update(
        THEIRS.id,
        { role: GuardianRole.Manager },
        MANAGER,
        ACTOR,
      ),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      controller.update(THEIRS.id, { realmScope: 'all' }, MANAGER, ACTOR),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      controller.create(
        {
          username: 'new',
          firstName: 'N',
          lastName: 'U',
          role: GuardianRole.User,
        },
        MANAGER,
        ACTOR,
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(accounts.update).not.toHaveBeenCalled();
    expect(accounts.create).not.toHaveBeenCalled();
  });

  it('leaves an admin’s changes as they were', async () => {
    const { controller, accounts } = setup();
    await controller.update(
      OTHER_MANAGER.id,
      { role: GuardianRole.Auditor },
      ADMIN,
      ACTOR,
    );
    await controller.create(
      {
        username: 'new',
        firstName: 'N',
        lastName: 'U',
        role: GuardianRole.Manager,
      },
      ADMIN,
      ACTOR,
    );
    await controller.remove(AUDITOR.id, ADMIN, ACTOR);
    expect(accounts.update).toHaveBeenCalledWith(
      OTHER_MANAGER.id,
      { role: GuardianRole.Auditor },
      ACTOR,
    );
    expect(accounts.create).toHaveBeenCalled();
    expect(accounts.remove).toHaveBeenCalledWith(AUDITOR.id, ACTOR);
    expect(accounts.one).not.toHaveBeenCalled();
  });
});
