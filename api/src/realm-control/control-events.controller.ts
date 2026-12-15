import { Controller, Get, Query, StreamableFile } from '@nestjs/common';

import { CurrentUser, RequirePermission } from '../auth/decorators';
import { RealmAccessService } from '../auth/realm-access.service';
import type { GuardianPrincipal } from '../auth/roles';
import { rangeFilename, streamedAttachment } from '../common/files';
import { RangeQueryDto, toRange, type Page } from '../common/paging';
import { ControlEventsService } from './control-events.service';
import type { RealmControlEventView } from './realm-control.dto';

/**
 * The control record across every realm, archived realms' included: what
 * Manage's Activity and Protect's overview read in one request rather than one
 * a realm. Auditor, as each realm's own record is; a manager of some realms
 * reads theirs.
 *
 * No prefix: `control-events.csv` sits beside `control-events`, not under it,
 * as every record's file does.
 */
@Controller()
export class ControlEventsController {
  constructor(
    private readonly events: ControlEventsService,
    private readonly realmAccess: RealmAccessService,
  ) {}

  /** `?from&to&limit&cursor`; each action names its realm. */
  @Get('control-events')
  @RequirePermission('audit-logs:read')
  async list(
    @Query() query: RangeQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<Page<RealmControlEventView>> {
    return this.events.listAll(toRange(query), await this.realmsOf(user));
  }

  /** The record over a period as CSV, whole, each row's realm by name: `?from&to`. */
  @Get('control-events.csv')
  @RequirePermission('audit-logs:read')
  async csv(
    @Query() query: RangeQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<StreamableFile> {
    const range = toRange(query);
    return streamedAttachment(
      this.events.csvAll(range, await this.realmsOf(user)),
      'text/csv; charset=utf-8',
      rangeFilename('control-events', range.from, range.to, 'csv'),
    );
  }

  /**
   * Whose record a person reads: every realm's (`null`), or a manager of some
   * realms' own. A service account still needs every realm.
   */
  private async realmsOf(user: GuardianPrincipal): Promise<string[] | null> {
    if (this.realmAccess.isServiceAccount(user)) {
      await this.realmAccess.assertAllRealms(
        user,
        'Cross-realm control events require access to all realms.',
      );
      return null;
    }
    return this.realmAccess.readableRealmIds(user);
  }
}
