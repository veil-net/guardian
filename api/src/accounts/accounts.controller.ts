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
  Req,
  StreamableFile,
} from '@nestjs/common';
import type { Request } from 'express';

import { CurrentUser, Roles } from '../auth/decorators';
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
} from './accounts.dto';
import { AccountsService, type Actor } from './accounts.service';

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
  constructor(private readonly accounts: AccountsService) {}

  @Get()
  @Roles(GuardianRole.Auditor)
  list(@CurrentUser('subject') subject: string): Promise<AccountsView> {
    return this.accounts.list(subject);
  }

  /** The record over a period, a page at a time: `?from&to&limit&cursor`. */
  @Get('events')
  @Roles(GuardianRole.Auditor)
  events(@Query() query: RangeQueryDto): Promise<Page<AccountEventView>> {
    return this.accounts.events(toRange(query));
  }

  /** The record over a period as CSV, whole: `?from&to`. */
  @Get('events.csv')
  @Roles(GuardianRole.Auditor)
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
  @Roles(GuardianRole.Admin)
  unlock(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: GuardianPrincipal,
    @Req() request: Request,
  ): Promise<AccountView> {
    return this.accounts.unlock(id, actorOf(user, request));
  }

  @Post()
  @Roles(GuardianRole.Admin)
  create(
    @Body() body: CreateAccountDto,
    @CurrentUser() user: GuardianPrincipal,
    @Req() request: Request,
  ): Promise<CreatedAccountView> {
    return this.accounts.create(body, actorOf(user, request));
  }

  @Patch(':id')
  @Roles(GuardianRole.Admin)
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: UpdateAccountDto,
    @CurrentUser() user: GuardianPrincipal,
    @Req() request: Request,
  ): Promise<AccountView> {
    return this.accounts.update(id, body, actorOf(user, request));
  }

  /** A new temporary password, answered once; the account's sessions end. */
  @Post(':id/password')
  @Roles(GuardianRole.Admin)
  resetPassword(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: GuardianPrincipal,
    @Req() request: Request,
  ): Promise<{ temporaryPassword: string }> {
    return this.accounts.resetPassword(id, actorOf(user, request));
  }

  @Post(':id/sign-out')
  @Roles(GuardianRole.Admin)
  @HttpCode(204)
  signOut(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: GuardianPrincipal,
    @Req() request: Request,
  ): Promise<void> {
    return this.accounts.signOut(id, actorOf(user, request));
  }

  @Delete(':id')
  @Roles(GuardianRole.Admin)
  @HttpCode(204)
  remove(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: GuardianPrincipal,
    @Req() request: Request,
  ): Promise<void> {
    return this.accounts.remove(id, actorOf(user, request));
  }
}

function actorOf(user: GuardianPrincipal, request: Request): Actor {
  return {
    subject: user.subject,
    username: user.username,
    sourceAddr: request.ip ?? request.socket.remoteAddress ?? null,
  };
}
