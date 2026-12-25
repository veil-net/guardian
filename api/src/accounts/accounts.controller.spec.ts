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

  /** The changes a check let through, by method. */
  let done: Record<string, number>;
  /**
   * A change that answers `value` once the controller's check, handed to it
   * to run inside its own turn (S8), lets it through.
   */
  const inTurn =
    <T>(name: string, value: T) =>
    async (...args: unknown[]): Promise<T> => {
      const within = args.at(-1);
      if (typeof within !== 'function') throw new Error(`${name}: no check`);
      await (within as () => Promise<void>)();
      done[name] = (done[name] ?? 0) + 1;
      return value;
    };

  const setup = () => {
    done = {};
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
      update: jest.fn(inTurn('update', THEIRS)),
      unlock: jest.fn(inTurn('unlock', THEIRS)),
      resetPassword: jest.fn(
        inTurn('resetPassword', { temporaryPassword: 'x' }),
      ),
      signOut: jest.fn(inTurn('signOut', undefined)),
      remove: jest.fn(inTurn('remove', undefined)),
      events: jest.fn().mockResolvedValue({ items: [], next: null }),
      usersAmong: jest.fn((ids: string[]) =>
        Promise.resolve(
          new Set(ids.filter((id) => roleOf(id) === GuardianRole.User)),
        ),
      ),
    };
    const realmAccess = {
      isServiceAccount: () => false,
      isAdmin: (u: GuardianPrincipal) => u === ADMIN,
      isAuditorOnly: () => false,
      readsEveryone: (u: GuardianPrincipal) =>
        u === ADMIN || u.roles.includes(GuardianRole.Auditor),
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
    // Their users alone: never another manager who owns a node there (S7).
    expect(accounts.events).toHaveBeenCalledWith(expect.anything(), {
      subjects: [THEIRS.id],
      actor: MANAGER.subject,
    });
    await controller.events({}, ADMIN);
    expect(accounts.events).toHaveBeenLastCalledWith(expect.anything(), null);
  });

  it('lists only the users who own a node in a realm they operate', async () => {
    const { controller, accounts } = setup();
    expect((await controller.list(MANAGER)).accounts).toEqual([THEIRS]);
    expect(accounts.list).toHaveBeenCalledWith(
      MANAGER.subject,
      new Set(MANAGED),
    );
    expect((await controller.list(ADMIN)).accounts).toEqual(EVERYONE);
    expect(accounts.list).toHaveBeenCalledWith(ADMIN.subject, undefined);
  });

  it('lists them from the list’s own roles, asking Keycloak nothing more (R2A-4)', async () => {
    const { controller, accounts } = setup();
    expect((await controller.list(MANAGER)).accounts).toEqual([THEIRS]);
    expect(accounts.usersAmong).not.toHaveBeenCalled();
    // One whose roles name an external auditor is no user of theirs.
    accounts.list.mockResolvedValueOnce({
      mode: 'standalone',
      accounts: [{ ...THEIRS, externalAuditor: true }],
    });
    expect((await controller.list(MANAGER)).accounts).toEqual([]);
  });

  it('asks Keycloak about the one account a change names, not every one they answer for (R2A-4)', async () => {
    const { controller, accounts } = setup();
    await controller.unlock(THEIRS.id, MANAGER, ACTOR);
    expect(accounts.usersAmong).toHaveBeenCalledTimes(1);
    expect(accounts.usersAmong).toHaveBeenCalledWith([THEIRS.id]);
    // One they don't answer for is refused without asking.
    await expect(
      controller.unlock(ELSEWHERE.id, MANAGER, ACTOR),
    ).rejects.toThrow(NotFoundException);
    expect(accounts.usersAmong).toHaveBeenCalledTimes(1);
  });

  it('offers as a node’s owner only those users, and themselves', async () => {
    const { controller, accounts } = setup();
    expect((await controller.owners(MANAGER)).map((o) => o.id)).toEqual([
      THEIRS.id,
      MANAGER.subject,
    ]);
    // Uses the roles owners() already reads from Keycloak, without usersAmong.
    expect(accounts.usersAmong).not.toHaveBeenCalled();
    expect(await controller.owners(ADMIN)).toHaveLength(EVERYONE.length + 1);
  });

  it('changes, locks, unlocks, resets, signs out and deletes their users, and nobody else, 404 as the list never showed them', async () => {
    const { controller } = setup();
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
    // Checked inside each change's own turn (S8): only THEIRS got through.
    expect(done).toEqual({
      update: 1,
      unlock: 1,
      resetPassword: 1,
      signOut: 1,
      remove: 1,
    });
  });

  it('never lets a manager give a role or a realm scope, nor make an account apart from its node', async () => {
    const { controller, accounts, realmAccess } = setup();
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
    // Refuses synchronously from the role check without querying DB/Keycloak.
    expect(realmAccess.managedPeople).not.toHaveBeenCalled();
    expect(accounts.usersAmong).not.toHaveBeenCalled();
  });

  it('reads everyone as a manager who is an auditor too, and still changes only their users (S15)', async () => {
    const { controller, accounts } = setup();
    const both: GuardianPrincipal = {
      ...MANAGER,
      roles: [GuardianRole.Manager, GuardianRole.Auditor, GuardianRole.User],
    };
    expect((await controller.list(both)).accounts).toEqual(EVERYONE);
    await controller.events({}, both);
    expect(accounts.events).toHaveBeenLastCalledWith(expect.anything(), null);
    await expect(
      controller.update(OTHER_MANAGER.id, { enabled: false }, both, ACTOR),
    ).rejects.toThrow(NotFoundException);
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
      expect.any(Function),
    );
    expect(accounts.create).toHaveBeenCalled();
    expect(accounts.remove).toHaveBeenCalledWith(
      AUDITOR.id,
      ACTOR,
      expect.any(Function),
    );
    expect(accounts.one).not.toHaveBeenCalled();
  });
});
