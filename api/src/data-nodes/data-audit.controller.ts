import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
} from '@nestjs/common';

import { CurrentUser, RequirePermission } from '../auth/decorators';
import { RealmAccessService } from '../auth/realm-access.service';
import type { GuardianPrincipal } from '../auth/roles';
import { DataAuditQueryDto, type DataOpView } from './data-nodes.dto';
import { DataNodesService } from './data-nodes.service';

const uuid = new ParseUUIDPipe({ version: '4' });

@Controller('data/audit')
export class AllRealmsDataAuditController {
  constructor(
    private readonly dataNodes: DataNodesService,
    private readonly realmAccess: RealmAccessService,
  ) {}

  @Get()
  @RequirePermission('data-audit:read')
  async query(
    @Query() query: DataAuditQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<{ items: DataOpView[]; nextCursor: string | null }> {
    const realmIds = await this.realmAccess.readableRealmIds(user);
    const ownedFilter = this.realmAccess.ownedNodeFilter(user);
    return this.dataNodes.queryAudit(realmIds, query, ownedFilter);
  }
}

@Controller('realms/:realmId/data/audit')
export class DataAuditController {
  constructor(
    private readonly dataNodes: DataNodesService,
    private readonly realmAccess: RealmAccessService,
  ) {}

  @Get()
  @RequirePermission('data-audit:read')
  async query(
    @Param('realmId', uuid) realmId: string,
    @Query() query: DataAuditQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<{ items: DataOpView[]; nextCursor: string | null }> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    const ownedFilter = this.realmAccess.ownedNodeFilter(user);
    return this.dataNodes.queryAudit([realmId], query, ownedFilter);
  }
}
