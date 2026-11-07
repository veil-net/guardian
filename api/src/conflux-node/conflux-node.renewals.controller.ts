import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  StreamableFile,
} from '@nestjs/common';

import { Roles } from '../auth/decorators';
import { GuardianRole } from '../auth/roles';
import { rangeFilename, slug, streamedAttachment } from '../common/files';
import { RangeQueryDto, toRange, type Page } from '../common/paging';
import { toRealmRenewalView, type RealmRenewalView } from './conflux-node.dto';
import { ConfluxNodeService } from './conflux-node.service';

const uuid = new ParseUUIDPipe({ version: '4' });

/**
 * An overlay realm's renewal record, every node's at once.
 *
 * `GET` is the latest of each node's renewals, which the console's Renewals
 * page, dashboard and node sheets read in one request per realm. `history` is
 * the whole record over a period, a page at a time, and `history.csv` the
 * same as a file, whole -- what an audit period needs.
 *
 * `auditor`, like the per-node route beside it
 * (`GET /realms/:realmId/nodes/:id/renewals`), and for the same reason: it
 * carries every refusal's reason and every source address.
 */
@Controller('realms/:realmId/renewals')
export class ConfluxNodeRenewalsController {
  constructor(private readonly nodes: ConfluxNodeService) {}

  @Get()
  @Roles(GuardianRole.Auditor)
  async list(
    @Param('realmId', uuid) realmId: string,
  ): Promise<RealmRenewalView[]> {
    return (await this.nodes.realmRenewals(realmId)).map(toRealmRenewalView);
  }

  /** `?from&to&limit&cursor`. */
  @Get('history')
  @Roles(GuardianRole.Auditor)
  history(
    @Param('realmId', uuid) realmId: string,
    @Query() query: RangeQueryDto,
  ): Promise<Page<RealmRenewalView>> {
    return this.nodes.realmRenewalHistory(realmId, toRange(query));
  }

  /** `?from&to`. */
  @Get('history.csv')
  @Roles(GuardianRole.Auditor)
  async historyCsv(
    @Param('realmId', uuid) realmId: string,
    @Query() query: RangeQueryDto,
  ): Promise<StreamableFile> {
    const range = toRange(query);
    const { realmName, stream } = await this.nodes.realmRenewalsCsv(
      realmId,
      range,
    );
    return streamedAttachment(
      stream,
      'text/csv; charset=utf-8',
      rangeFilename(`renewals-${slug(realmName)}`, range.from, range.to, 'csv'),
    );
  }
}
