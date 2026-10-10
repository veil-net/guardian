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
} from '@nestjs/common';
import type { Request } from 'express';

import { CurrentUser, Roles } from '../auth/decorators';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import {
  CreateAccountDto,
  ListAccountEventsDto,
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

  @Get('events')
  @Roles(GuardianRole.Auditor)
  events(@Query() query: ListAccountEventsDto): Promise<AccountEventView[]> {
    return this.accounts.events(query.limit);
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
