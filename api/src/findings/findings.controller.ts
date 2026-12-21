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
  Query,
} from '@nestjs/common';

import { CurrentUser, RequirePermission } from '../auth/decorators';
import { RealmAccessService } from '../auth/realm-access.service';
import type { GuardianPrincipal } from '../auth/roles';
import { RealmService } from '../realm/realm.service';
import {
  FindingListQueryDto,
  FindingStatusDto,
  FindingSummaryQueryDto,
  ReportFindingDto,
  UpdateFindingDto,
} from './findings.dto';
import {
  FindingsService,
  type FindingDetail,
  type FindingPage,
  type FindingSummary,
  type FindingView,
  type ReportOutcome,
} from './findings.service';

/**
 * Findings: an AI agent's conclusions from the flow store, and people's
 * decisions about them.
 *
 * **`findings:read`** lists and reads them: an auditor, a manager in their
 * realms, an admin, and a service account granted it; a `user` only those
 * about their own nodes (`nodeOwnerOf`), and decides none, since that needs
 * a realm's operator.
 * **`findings:write`** reports and updates (the agent's service account) or
 * acknowledges, marks not a threat, resolves and ticks steps done (a manager
 * operating the realm, or an admin): `FindingsService` holds each to its side.
 *
 * Scoped as every realm route is: the realm by its id (404 if there is none,
 * or it is not the caller's), and its own findings. Only a report looks the
 * realm up, so that one for a realm that does not exist is a 404; every other
 * route reads a finding of the realm, which answers 404 for none.
 */
@Controller()
export class FindingsController {
  constructor(
    private readonly findings: FindingsService,
    private readonly realmAccess: RealmAccessService,
    private readonly realms: RealmService,
  ) {}

  /** Every realm's the caller may read, most recently changed first. */
  @Get('findings')
  @RequirePermission('findings:read')
  list(
    @Query() query: FindingListQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<FindingPage> {
    return this.findings.list(user, query);
  }

  /** The same realms' findings in figures: open by severity and category, each day's, time to acknowledge. */
  @Get('findings/summary')
  @RequirePermission('findings:read')
  summary(
    @Query() query: FindingSummaryQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<FindingSummary> {
    return this.findings.summary(user, query);
  }

  @Post('realms/:realmId/findings')
  @RequirePermission('findings:write')
  async report(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Body() body: ReportFindingDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<ReportOutcome> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    await this.realms.findActive(realmId);
    return this.findings.report(realmId, user, body);
  }

  @Get('realms/:realmId/findings/:id')
  @RequirePermission('findings:read')
  async get(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<FindingDetail> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return this.findings.get(realmId, user, id);
  }

  @Post('realms/:realmId/findings/:id/updates')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('findings:write')
  async update(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: UpdateFindingDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<Pick<FindingView, 'id' | 'status' | 'severity'>> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.findings.update(realmId, user, id, body);
  }

  @Post('realms/:realmId/findings/:id/status')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('findings:write')
  async status(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: FindingStatusDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<Pick<FindingView, 'id' | 'status'>> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.findings.setStatus(realmId, user, id, body);
  }

  @Post('realms/:realmId/findings/:id/actions/:index/done')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('findings:write')
  async actionDone(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('index', ParseIntPipe) index: number,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<Pick<FindingView, 'id' | 'actions'>> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.findings.actionDone(realmId, user, id, index);
  }
}
