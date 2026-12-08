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
} from '@nestjs/common';

import { Roles } from '../auth/decorators';
import { GuardianRole } from '../auth/roles';
import { CurrentActor, type Actor } from '../common/actor';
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
 * Intentionally carries NO `@ServiceScope(...)` on any handler so a service
 * account can never create, escalate, rotate, or revoke service accounts.
 */
@Controller('service-accounts')
export class ServiceAccountsController {
  constructor(private readonly serviceAccounts: ServiceAccountsService) {}

  @Get()
  @Roles(GuardianRole.Auditor)
  list(): Promise<ServiceAccountsListView> {
    return this.serviceAccounts.list();
  }

  @Get('events')
  @Roles(GuardianRole.Auditor)
  events(
    @Query() query: RangeQueryDto,
  ): Promise<Page<ServiceAccountEventView>> {
    return this.serviceAccounts.events(toRange(query));
  }

  @Get(':id')
  @Roles(GuardianRole.Auditor)
  findOne(@Param('id', uuid) id: string): Promise<ServiceAccountView> {
    return this.serviceAccounts.findOne(id);
  }

  @Post()
  @Roles(GuardianRole.Admin)
  create(
    @Body() body: CreateServiceAccountDto,
    @CurrentActor() actor: Actor,
  ): Promise<CreatedServiceAccountView> {
    return this.serviceAccounts.create(body, actor);
  }

  @Patch(':id')
  @Roles(GuardianRole.Admin)
  update(
    @Param('id', uuid) id: string,
    @Body() body: UpdateServiceAccountDto,
    @CurrentActor() actor: Actor,
  ): Promise<ServiceAccountView> {
    return this.serviceAccounts.update(id, body, actor);
  }

  @Post(':id/rotate')
  @HttpCode(HttpStatus.OK)
  @Roles(GuardianRole.Admin)
  rotate(
    @Param('id', uuid) id: string,
    @CurrentActor() actor: Actor,
  ): Promise<RotatedServiceAccountView> {
    return this.serviceAccounts.rotate(id, actor);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(GuardianRole.Admin)
  revoke(
    @Param('id', uuid) id: string,
    @CurrentActor() actor: Actor,
  ): Promise<void> {
    return this.serviceAccounts.revoke(id, actor);
  }
}
