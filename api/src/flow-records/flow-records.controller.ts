import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';

import { CurrentUser, RequirePermission } from '../auth/decorators';
import { RealmAccessService } from '../auth/realm-access.service';
import type { GuardianPrincipal } from '../auth/roles';
import { RealmService } from '../realm/realm.service';
import {
  FlowCompareDto,
  FlowSearchDto,
  FlowSummaryDto,
} from './flow-query.dto';
import {
  FlowQueryService,
  type Coverage,
  type FlowPage,
  type FlowRecordView,
  type FlowSummary,
} from './flow-query.service';

/**
 * A realm's flow records, as an AI agent queries them over MCP: search,
 * summarize, compare two windows, one record whole, and which nodes are
 * observed.
 *
 * **`flow-records:read`**: an auditor, a manager in their realms, an admin,
 * and a service account granted it. Never a `user`: a record names the
 * process, PID, user and client address behind a flow, which no other route
 * shows.
 *
 * **Scoped as every realm route is**: the realm by its id (404 if there is
 * none, or it is not the caller's), and its own nodes' records, not its
 * sub-realms'. The queries are `POST`s because their filters are a body, and
 * read nothing but the store (`FlowQueryService`, which holds them to their
 * limits).
 */
@Controller('realms/:realmId/flow-records')
export class FlowRecordsController {
  constructor(
    private readonly queries: FlowQueryService,
    private readonly realmAccess: RealmAccessService,
    private readonly realms: RealmService,
  ) {}

  @Post('search')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('flow-records:read')
  async search(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Body() body: FlowSearchDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<FlowPage> {
    await this.realm(realmId, user);
    return this.queries.search(realmId, user, body);
  }

  @Post('summarize')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('flow-records:read')
  async summarize(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Body() body: FlowSummaryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<FlowSummary> {
    await this.realm(realmId, user);
    return this.queries.summarize(realmId, user, body);
  }

  @Post('compare')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('flow-records:read')
  async compare(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Body() body: FlowCompareDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<FlowSummary> {
    await this.realm(realmId, user);
    return this.queries.compare(realmId, user, body);
  }

  @Get('coverage')
  @RequirePermission('flow-records:read')
  async coverage(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<Coverage> {
    await this.realm(realmId, user);
    return this.queries.coverage(realmId, user);
  }

  @Get(':id')
  @RequirePermission('flow-records:read')
  async get(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<FlowRecordView> {
    await this.realm(realmId, user);
    return this.queries.get(realmId, user, id);
  }

  /** The caller may read the realm, and it exists. */
  private async realm(realmId: string, user: GuardianPrincipal) {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    await this.realms.findOne(realmId);
  }
}
