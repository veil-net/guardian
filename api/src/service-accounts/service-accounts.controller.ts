import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  type StreamableFile,
} from '@nestjs/common';

import { AccountsService } from '../accounts/accounts.service';
import { RequirePermission } from '../auth/decorators';
import { CurrentActor, type Actor } from '../common/actor';
import { rangeFilename, streamedAttachment } from '../common/files';
import { RangeQueryDto, toRange, type Page } from '../common/paging';
import {
  CreateServiceAccountDto,
  UpdateServiceAccountDto,
  type CreatedServiceAccountView,
  type RotatedServiceAccountView,
  type ServiceAccountEventView,
  type ServiceAccountView,
  type ServiceAccountsListView,
} from './service-accounts.dto';
import { ServiceAccountsService } from './service-accounts.service';

const uuid = new ParseUUIDPipe({ version: '4' });

/**
 * Human-managed service accounts for MCP and external automation.
 *
 * `service-accounts` is strictly human-only in the RBAC resource catalogue so a
 * service account can never read, create, escalate, rotate, or revoke service
 * accounts.
 */
@Controller('service-accounts')
export class ServiceAccountsController {
  constructor(
    private readonly serviceAccounts: ServiceAccountsService,
    /** What a person's agent's owner holds, which a privilege an admin gives it must be within. */
    private readonly people: AccountsService,
  ) {}

  @Get()
  @RequirePermission('service-accounts:read')
  list(): Promise<ServiceAccountsListView> {
    return this.serviceAccounts.list();
  }

  @Get('events')
  @RequirePermission('service-accounts:read')
  events(
    @Query() query: RangeQueryDto,
  ): Promise<Page<ServiceAccountEventView>> {
    return this.serviceAccounts.events(toRange(query));
  }

  @Get('events.csv')
  @RequirePermission('service-accounts:read')
  eventsCsv(@Query() query: RangeQueryDto): StreamableFile {
    const range = toRange(query);
    return streamedAttachment(
      this.serviceAccounts.eventsCsv(range),
      'text/csv; charset=utf-8',
      rangeFilename('service-account-events', range.from, range.to, 'csv'),
    );
  }

  @Get(':id')
  @RequirePermission('service-accounts:read')
  findOne(@Param('id', uuid) id: string): Promise<ServiceAccountView> {
    return this.serviceAccounts.findOne(id);
  }

  @Post()
  @RequirePermission('service-accounts:write')
  create(
    @Body() body: CreateServiceAccountDto,
    @CurrentActor() actor: Actor,
  ): Promise<CreatedServiceAccountView> {
    return this.serviceAccounts.create(body, actor);
  }

  @Patch(':id')
  @RequirePermission('service-accounts:write')
  update(
    @Param('id', uuid) id: string,
    @Body() body: UpdateServiceAccountDto,
    @CurrentActor() actor: Actor,
  ): Promise<ServiceAccountView> {
    return this.serviceAccounts.update(id, body, actor, 'admin', {
      ownerRoles: (subject) => this.people.rolesOf(subject),
    });
  }

  @Post(':id/rotate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('service-accounts:write')
  rotate(
    @Param('id', uuid) id: string,
    @CurrentActor() actor: Actor,
  ): Promise<RotatedServiceAccountView> {
    return this.serviceAccounts.rotate(id, actor);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('service-accounts:write')
  revoke(
    @Param('id', uuid) id: string,
    @CurrentActor() actor: Actor,
  ): Promise<void> {
    return this.serviceAccounts.revoke(id, actor);
  }
}
