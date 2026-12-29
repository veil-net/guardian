import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  StreamableFile,
} from '@nestjs/common';

import { CurrentUser, RequirePermission } from '../auth/decorators';
import { RealmAccessService } from '../auth/realm-access.service';
import type { GuardianPrincipal } from '../auth/roles';
import { rangeFilename, streamedAttachment } from '../common/files';
import { DataAuditQueryDto, type DataOpView } from './data-nodes.dto';
import { DataNodesService } from './data-nodes.service';

@Controller('data')
export class AllRealmsDataAuditController {
  constructor(
    private readonly dataNodes: DataNodesService,
    private readonly realmAccess: RealmAccessService,
  ) {}

  @Get('audit')
  @RequirePermission('data-audit:read')
  async query(
    @Query() query: DataAuditQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<{ items: DataOpView[]; nextCursor: string | null }> {
    const realmIds = await this.realmAccess.readableRealmIds(user);
    const ownedFilter = this.realmAccess.ownedNodeFilter(user);
    return this.dataNodes.queryAudit(realmIds, query, ownedFilter);
  }

  @Get('audit.csv')
  @RequirePermission('data-audit:read')
  async csv(
    @Query() query: DataAuditQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<StreamableFile> {
    const realmIds = await this.realmAccess.readableRealmIds(user);
    const ownedFilter = this.realmAccess.ownedNodeFilter(user);
    const from = query.from ? new Date(query.from) : undefined;
    const to = query.to ? new Date(query.to) : undefined;
    return streamedAttachment(
      this.dataNodes.auditCsv(realmIds, query, ownedFilter),
      'text/csv; charset=utf-8',
      rangeFilename('data-audit', from, to, 'csv'),
    );
  }
}

@Controller('realms/:realmId/data')
export class DataAuditController {
  constructor(
    private readonly dataNodes: DataNodesService,
    private readonly realmAccess: RealmAccessService,
  ) {}

  @Get('audit')
  @RequirePermission('data-audit:read')
  async query(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Query() query: DataAuditQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<{ items: DataOpView[]; nextCursor: string | null }> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    const ownedFilter = this.realmAccess.ownedNodeFilter(user);
    return this.dataNodes.queryAudit([realmId], query, ownedFilter);
  }

  @Get('audit.csv')
  @RequirePermission('data-audit:read')
  async csv(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Query() query: DataAuditQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<StreamableFile> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    const ownedFilter = this.realmAccess.ownedNodeFilter(user);
    const from = query.from ? new Date(query.from) : undefined;
    const to = query.to ? new Date(query.to) : undefined;
    return streamedAttachment(
      this.dataNodes.auditCsv([realmId], query, ownedFilter),
      'text/csv; charset=utf-8',
      rangeFilename('data-audit', from, to, 'csv'),
    );
  }
}
