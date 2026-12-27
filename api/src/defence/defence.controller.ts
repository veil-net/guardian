import { Controller, ForbiddenException, Get } from '@nestjs/common';

import { CurrentUser, RequirePermission } from '../auth/decorators';
import { RealmAccessService } from '../auth/realm-access.service';
import type { GuardianPrincipal } from '../auth/roles';
import { DefenceService, type DefenceOverview } from './defence.service';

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
}
