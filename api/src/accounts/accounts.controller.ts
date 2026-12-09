import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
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
import type { GuardianPrincipal } from '../auth/roles';
import {
  CreateAccountDto,
  UpdateAccountDto,
  type AccountEventView,
  type AccountView,
  type AccountsView,
  type CreatedAccountView,
  type OwnerDirectoryEntry,
} from './accounts.dto';
import { AccountsService } from './accounts.service';

/**
 * The people who may sign in to this console, and what each may do.
 *
 * **Reading is `auditor`, and that is the access review**: who holds which
 * role, who has not finished signing in for the first time, who is disabled,
 * and every change an admin made, by whom. A user does not read it.
 *
 * **Every write is `admin`.** Granting a role is granting what that role does,
 * and the top of the ladder can grant itself; a tier below that could hand out
 * admin would be admin in all but name.
 *
 * `:id` is the Keycloak subject, which is a UUID.
 */
@Controller('accounts')
export class AccountsController {
  constructor(
    private readonly accounts: AccountsService,
    private readonly realmAccess: RealmAccessService,
  ) {}

  @Get()
  @RequirePermission('accounts:read')
  async list(@CurrentUser() user: GuardianPrincipal): Promise<AccountsView> {
    await this.realmAccess.assertAllRealms(
      user,
      'Global account listing requires access to all realms; use GET /accounts/owners to assign node ownership.',
    );
    return this.accounts.list(user.subject);
  }

  /**
   * Minimal user directory (`id`, `username`, `firstName`, `lastName`, `enabled`)
   * so any manager — including sub-realm-scoped managers — can assign node
   * ownership to any enabled user without reading global audit/role metadata.
   */
  @Get('owners')
  @RequirePermission('nodes:write')
  @HumanOnly()
  owners(): Promise<OwnerDirectoryEntry[]> {
    return this.accounts.owners();
  }

  /** The record over a period, a page at a time: `?from&to&limit&cursor`. */
  @Get('events')
  @RequirePermission('audit-logs:read')
  @HumanOnly()
  events(@Query() query: RangeQueryDto): Promise<Page<AccountEventView>> {
    return this.accounts.events(toRange(query));
  }

  /** The record over a period as CSV, whole: `?from&to`. */
  @Get('events.csv')
  @RequirePermission('audit-logs:read')
  @HumanOnly()
  eventsCsv(@Query() query: RangeQueryDto): StreamableFile {
    const range = toRange(query);
    return streamedAttachment(
      this.accounts.eventsCsv(range),
      'text/csv; charset=utf-8',
      rangeFilename('account-events', range.from, range.to, 'csv'),
    );
  }

  /** Lets in an account Keycloak's brute-force detection locked out. */
  @Post(':id/unlock')
  @HttpCode(200)
  @RequirePermission('accounts:write')
  unlock(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentActor() actor: Actor,
  ): Promise<AccountView> {
    return this.accounts.unlock(id, actor);
  }

  @Post()
  @RequirePermission('accounts:write')
  create(
    @Body() body: CreateAccountDto,
    @CurrentActor() actor: Actor,
  ): Promise<CreatedAccountView> {
    return this.accounts.create(body, actor);
  }

  @Patch(':id')
  @RequirePermission('accounts:write')
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: UpdateAccountDto,
    @CurrentActor() actor: Actor,
  ): Promise<AccountView> {
    return this.accounts.update(id, body, actor);
  }

  /** A new temporary password, answered once; the account's sessions end. */
  @Post(':id/password')
  @RequirePermission('accounts:write')
  resetPassword(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentActor() actor: Actor,
  ): Promise<{ temporaryPassword: string }> {
    return this.accounts.resetPassword(id, actor);
  }

  @Post(':id/sign-out')
  @RequirePermission('accounts:write')
  @HttpCode(204)
  signOut(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentActor() actor: Actor,
  ): Promise<void> {
    return this.accounts.signOut(id, actor);
  }

  @Delete(':id')
  @RequirePermission('accounts:write')
  @HttpCode(204)
  remove(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentActor() actor: Actor,
  ): Promise<void> {
    return this.accounts.remove(id, actor);
  }
}
