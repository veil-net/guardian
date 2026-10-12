import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';

import { Roles } from '../auth/decorators';
import { GuardianRole } from '../auth/roles';
import { RealmService } from '../realm/realm.service';
import { ControlEventsService } from './control-events.service';
import {
  ListControlEventsDto,
  type ControlEventView,
} from './realm-control.dto';

/**
 * Realm control: what operators do to a realm's nodes through its admin node,
 * and the record of it.
 */
@Controller('realms/:realmId')
export class RealmControlController {
  constructor(
    private readonly realms: RealmService,
    private readonly events: ControlEventsService,
  ) {}

  /**
   * Every action taken in a realm, newest first — refusals included. Auditor,
   * as the other records are: who acted on which machine, and from where.
   */
  @Get('control-events')
  @Roles(GuardianRole.Auditor)
  async controlEvents(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Query() query: ListControlEventsDto,
  ): Promise<ControlEventView[]> {
    await this.realms.findOne(realmId);

    return this.events.list(realmId, query.limit);
  }
}
