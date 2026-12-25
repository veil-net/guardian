import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  StreamableFile,
} from '@nestjs/common';
import { CurrentUser, HumanOnly, RequirePermission } from '../auth/decorators';
import { RealmAccessService } from '../auth/realm-access.service';
import { CurrentActor, type Actor } from '../common/actor';
import { rangeFilename, streamedAttachment } from '../common/files';
import { RangeQueryDto, toRange, type Page } from '../common/paging';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import {
  CreateAccountDto,
  UpdateAccountDto,
  type AccountEventView,
  type AccountView,
  type AccountsView,
  type CreatedAccountView,
  type OwnerDirectoryEntry,
} from './accounts.dto';
import { AccountsService, type RecordScope } from './accounts.service';

/**
 * The people who may sign in to this console, and what each may do.
 *
 * **Reading is `auditor`, and that is the access review**: who holds which
 * role, who has not finished signing in for the first time, who is disabled,
 * and every change an admin made, by whom. A user does not read it.
 *
 * **Granting a role is `admin`'s alone.** Granting a role is granting what
 * that role does, and the top of the ladder can grant itself; a tier below
 * that could hand out admin would be admin in all but name.
 *
 * **A manager runs the users of their realms**: they see only the users who
 * own a node in a realm they operate, and enable, disable, unlock, reset,
 * sign out and delete those, never giving a role. They make a user together
 * with the node the user owns (`POST /realms/{realmId}/nodes/{id}/owner-account`),
 * so no user they make is one they could not see.
 *
 * `:id` is the Keycloak subject, which is a UUID.
 */
@Controller('accounts')
export class AccountsController {
  constructor(
    private readonly accounts: AccountsService,
    private readonly realmAccess: RealmAccessService,
  ) {}

  /**
   * Everyone, for an admin or an auditor; for a manager, only the users they
   * answer for (`managed`): no other manager, admin or auditor.
   */
  @Get()
  @RequirePermission('accounts:read')
  async list(@CurrentUser() user: GuardianPrincipal): Promise<AccountsView> {
    if (this.realmAccess.isServiceAccount(user)) {
      await this.realmAccess.assertAllRealms(
        user,
        'Global account listing requires access to all realms; use GET /accounts/owners to assign node ownership.',
      );
    }
    const owners = await this.nodeOwners(user, 'read');
    const view = await this.accounts.list(user.subject, owners ?? undefined);
    if (!owners) return view;
    // Users alone, by the roles the list already read (as `usersAmong` judges).
    return {
      ...view,
      accounts: view.accounts.filter(
        (a) =>
          owners.has(a.id) &&
          a.role === GuardianRole.User &&
          !a.externalAuditor,
      ),
    };
  }

  /**
   * The users a manager answers for: those who own a node in a realm the
   * manager operates. Null for one who answers for everyone: an admin, an
   * auditor or all-realms service account, who only read, and for reading,
   * anyone who reads everyone (`readsEveryone`: a manager who is an auditor
   * too still changes only their users).
   */
  private async managed(
    user: GuardianPrincipal,
    purpose: 'read' | 'write' = 'write',
  ): Promise<Set<string> | null> {
    const owners = await this.nodeOwners(user, purpose);
    // Users alone: never another manager, an admin or an auditor who owns a
    // node there.
    return owners && this.accounts.usersAmong([...owners]);
  }

  /**
   * Whoever owns a node in a realm the manager operates, whatever their role
   * (`managed` keeps the users among them); null as for `managed`.
   */
  private async nodeOwners(
    user: GuardianPrincipal,
    purpose: 'read' | 'write',
  ): Promise<Set<string> | null> {
    if (
      this.realmAccess.isAdmin(user) ||
      this.realmAccess.isAuditorOnly(user) ||
      this.realmAccess.isServiceAccount(user) ||
      (purpose === 'read' && this.realmAccess.readsEveryone(user))
    ) {
      return null;
    }
    return new Set((await this.realmAccess.managedPeople(user)) ?? []);
  }

  /**
   * Whose account record a person reads: everyone's (`null`), or a
   * manager's, the people they answer for and what they did themselves.
   */
  private async recordOf(user: GuardianPrincipal): Promise<RecordScope | null> {
    const managed = await this.managed(user, 'read');
    return managed ? { subjects: [...managed], actor: user.subject } : null;
  }

  /**
   * The check a change by a manager runs inside its own turn
   * (`AccountsService`): anyone but a user they answer for is refused as not
   * found, since their list never showed them.
   */
  private manages(user: GuardianPrincipal, id: string) {
    return async () => {
      const owners = await this.nodeOwners(user, 'write');
      if (!owners) return;
      // Keycloak asked about this one account alone.
      if (!owners.has(id) || !(await this.accounts.usersAmong([id])).has(id)) {
        throw new NotFoundException('Account not found.');
      }
    };
  }

  /**
   * Minimal user directory (`id`, `username`, `firstName`, `lastName`, `enabled`)
   * so a manager -- of every realm or of some -- can hand a node to an
   * enabled user they answer for, or back to themselves, without reading
   * global audit/role metadata. An admin's lists every enabled account.
   */
  @Get('owners')
  @RequirePermission('nodes:write')
  @HumanOnly()
  async owners(
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<OwnerDirectoryEntry[]> {
    const owners = await this.nodeOwners(user, 'write');
    if (!owners) return this.accounts.owners();
    // A manager hands a node to a user they answer for, or keeps it.
    return this.accounts.owners(
      (id, role) =>
        id === user.subject || (owners.has(id) && role === GuardianRole.User),
    );
  }

  /** The record over a period, a page at a time: `?from&to&limit&cursor`. */
  @Get('events')
  @RequirePermission('audit-logs:read')
  @HumanOnly()
  async events(
    @Query() query: RangeQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<Page<AccountEventView>> {
    return this.accounts.events(toRange(query), await this.recordOf(user));
  }

  /** The record over a period as CSV, whole: `?from&to`. */
  @Get('events.csv')
  @RequirePermission('audit-logs:read')
  @HumanOnly()
  async eventsCsv(
    @Query() query: RangeQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<StreamableFile> {
    const range = toRange(query);
    return streamedAttachment(
      this.accounts.eventsCsv(range, await this.recordOf(user)),
      'text/csv; charset=utf-8',
      rangeFilename('account-events', range.from, range.to, 'csv'),
    );
  }

  /** Lets in an account Keycloak's brute-force detection locked out. */
  @Post(':id/unlock')
  @HttpCode(200)
  @RequirePermission('accounts:write')
  async unlock(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<AccountView> {
    return this.accounts.unlock(id, actor, this.manages(user, id));
  }

  @Post()
  @RequirePermission('accounts:write')
  async create(
    @Body() body: CreateAccountDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<CreatedAccountView> {
    if (!this.realmAccess.isAdmin(user)) {
      throw new ForbiddenException(
        'A manager makes a user together with the node they own: POST /realms/{realmId}/nodes/{id}/owner-account.',
      );
    }
    return this.accounts.create(body, actor);
  }

  @Patch(':id')
  @RequirePermission('accounts:write')
  async update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: UpdateAccountDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<AccountView> {
    if (
      (body.role !== undefined || body.realmScope !== undefined) &&
      !this.realmAccess.isAdmin(user)
    ) {
      throw new ForbiddenException(
        'A manager may enable or disable a user, never give a role or a realm scope.',
      );
    }
    return this.accounts.update(id, body, actor, this.manages(user, id));
  }

  /** A new temporary password, answered once; the account's sessions end. */
  @Post(':id/password')
  @RequirePermission('accounts:write')
  async resetPassword(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<{ temporaryPassword: string }> {
    return this.accounts.resetPassword(id, actor, this.manages(user, id));
  }

  @Post(':id/sign-out')
  @RequirePermission('accounts:write')
  @HttpCode(204)
  async signOut(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<void> {
    return this.accounts.signOut(id, actor, this.manages(user, id));
  }

  @Delete(':id')
  @RequirePermission('accounts:write')
  @HttpCode(204)
  async remove(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<void> {
    return this.accounts.remove(id, actor, this.manages(user, id));
  }
}
