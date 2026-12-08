import {
  Controller,
  ForbiddenException,
  Get,
  Query,
  StreamableFile,
} from '@nestjs/common';

import { CurrentUser, Roles, ServiceScope } from '../auth/decorators';
import { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import { rangeFilename, streamedAttachment } from '../common/files';
import { RangeQueryDto, toRange, type Page } from '../common/paging';
import { ControlEventsService } from './control-events.service';
import type { RealmControlEventView } from './realm-control.dto';

/**
 * The control record across every realm, archived realms' included: what
 * Manage's Activity and Protect's overview read in one request rather than one
 * a realm. Auditor, as each realm's own record is.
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
  @Roles(GuardianRole.Auditor)
  @ServiceScope('audit:read')
  list(
    @Query() query: RangeQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<Page<RealmControlEventView>> {
    if (this.realmAccess.isServiceAccount(user) && user.realmScope !== 'all') {
      throw new ForbiddenException(
        'Cross-realm control events require realmScope "all".',
      );
    }
    return this.events.listAll(toRange(query));
  }

  /** The record over a period as CSV, whole, each row's realm by name: `?from&to`. */
  @Get('control-events.csv')
  @Roles(GuardianRole.Auditor)
  @ServiceScope('audit:read')
  csv(
    @Query() query: RangeQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): StreamableFile {
    if (this.realmAccess.isServiceAccount(user) && user.realmScope !== 'all') {
      throw new ForbiddenException(
        'Cross-realm control events require realmScope "all".',
      );
    }
    const range = toRange(query);
    return streamedAttachment(
      this.events.csvAll(range),
      'text/csv; charset=utf-8',
      rangeFilename('control-events', range.from, range.to, 'csv'),
    );
  }
}
