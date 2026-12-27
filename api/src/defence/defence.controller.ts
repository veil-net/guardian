import { Controller, ForbiddenException, Get, Query } from '@nestjs/common';

import { CurrentUser, RequirePermission } from '../auth/decorators';
import { RealmAccessService } from '../auth/realm-access.service';
import type { GuardianPrincipal } from '../auth/roles';
import {
  ListDefenceCatchesQueryDto,
  ListDefenceProtectionsQueryDto,
} from './defence.dto';
import {
  DefenceService,
  type DefenceCatchesResponse,
  type DefenceOverview,
  type DefenceProtectionsPage,
} from './defence.service';

@Controller('defence')
export class DefenceController {
  constructor(
    private readonly defence: DefenceService,
    private readonly realmAccess: RealmAccessService,
  ) {}

  @Get('overview')
  @RequirePermission('policies:read')
  async overview(
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<DefenceOverview> {
    if (this.realmAccess.isUserOnly(user)) {
      throw new ForbiddenException('Forbidden resource');
    }
    const readable = await this.realmAccess.readableRealmIds(user);
    return this.defence.overview(readable);
  }

  @Get('catches')
  @RequirePermission('policies:read')
  async catches(
    @CurrentUser() user: GuardianPrincipal,
    @Query() query: ListDefenceCatchesQueryDto,
  ): Promise<DefenceCatchesResponse> {
    if (this.realmAccess.isUserOnly(user)) {
      throw new ForbiddenException('Forbidden resource');
    }
    const readable = await this.realmAccess.readableRealmIds(user);
    return this.defence.catches(readable, query);
  }

  @Get('protections')
  @RequirePermission('policies:read')
  async protections(
    @CurrentUser() user: GuardianPrincipal,
    @Query() query: ListDefenceProtectionsQueryDto,
  ): Promise<DefenceProtectionsPage> {
    if (this.realmAccess.isUserOnly(user)) {
      throw new ForbiddenException('Forbidden resource');
    }
    const readable = await this.realmAccess.readableRealmIds(user);
    return this.defence.protections(readable, query);
  }
}
