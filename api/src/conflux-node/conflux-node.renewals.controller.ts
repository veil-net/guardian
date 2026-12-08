import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  StreamableFile,
} from '@nestjs/common';

import { CurrentUser, Roles, ServiceScope } from '../auth/decorators';
import { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import { rangeFilename, slug, streamedAttachment } from '../common/files';
import { NodeRangeQueryDto, toRange, type Page } from '../common/paging';
import type { RealmRenewalSummary, RealmRenewalView } from './conflux-node.dto';
import { ConfluxNodeService } from './conflux-node.service';

const uuid = new ParseUUIDPipe({ version: '4' });

/**
 * An overlay realm's renewal record, every node's at once.
 *
 * `GET` is the last day at a glance -- each hour's renewed and refused,
 * counted in Postgres, the latest refusal, and each node's latest attempt --
 * which the console's figures and badges read in one request per realm.
 * `history` is the whole record over a period, a page at a time, every node's
 * or one node's (`?node=`), and `history.csv` the same as a file, whole --
 * what the Renewals page, a node's sheet and an audit period read.
 *
 * **`auditor`, which is the tier this record exists for** -- and, through the
 * composites, every tier above it. It is what the machines have actually been
 * doing, as opposed to what they were authorised to do, and it carries every
 * refusal's reason and every source address, which the machine itself is
 * never told: every refusal answers it with the same status and the same
 * body. Somebody deploying a machine needs to know whether it came up, which
 * telemetry answers to a `user`.
 */
@Controller('realms/:realmId/renewals')
export class ConfluxNodeRenewalsController {
  constructor(
    private readonly nodes: ConfluxNodeService,
    private readonly realmAccess: RealmAccessService,
  ) {}

  @Get()
  @Roles(GuardianRole.Auditor, GuardianRole.Manager)
  @ServiceScope('telemetry:read', 'audit:read')
  async summary(
    @Param('realmId', uuid) realmId: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<RealmRenewalSummary> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return this.nodes.realmRenewals(realmId);
  }

  /** `?from&to&limit&cursor`, and `node` for one node's. */
  @Get('history')
  @Roles(GuardianRole.Auditor, GuardianRole.Manager)
  @ServiceScope('telemetry:read', 'audit:read')
  async history(
    @Param('realmId', uuid) realmId: string,
    @Query() query: NodeRangeQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<Page<RealmRenewalView>> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return this.nodes.realmRenewalHistory(realmId, toRange(query), query.node);
  }

  /** `?from&to`, and `node` for one node's. */
  @Get('history.csv')
  @Roles(GuardianRole.Auditor, GuardianRole.Manager)
  @ServiceScope('telemetry:read', 'audit:read')
  async historyCsv(
    @Param('realmId', uuid) realmId: string,
    @Query() query: NodeRangeQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<StreamableFile> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    const range = toRange(query);
    const { realmName, stream } = await this.nodes.realmRenewalsCsv(
      realmId,
      range,
      query.node,
    );
    return streamedAttachment(
      stream,
      'text/csv; charset=utf-8',
      rangeFilename(`renewals-${slug(realmName)}`, range.from, range.to, 'csv'),
    );
  }
}
