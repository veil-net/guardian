import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';

import { Roles } from '../auth/decorators';
import { GuardianRole } from '../auth/roles';
import { toRealmRenewalView, type RealmRenewalView } from './conflux-node.dto';
import { ConfluxNodeService } from './conflux-node.service';

/**
 * An overlay realm's renewal record, every node's at once: what the console's
 * Renewals page, dashboard and node sheets read, in one request per realm.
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
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
  ): Promise<RealmRenewalView[]> {
    return (await this.nodes.realmRenewals(realmId)).map(toRealmRenewalView);
  }
}
