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
import { attachment, slug } from '../common/files';
import {
  InventoryQueryDto,
  withDefaults,
  type InventoryView,
  type MachineView,
  type ServiceDetail,
} from './inventory.dto';
import type { PlanView } from './inventory.plan';
import { InventoryService } from './inventory.service';

/**
 * A realm's post-quantum inventory: every service its machines' observers saw
 * an application reach, how its keys were agreed, and how exposed that is.
 *
 * **`auditor`, like flows.** The rows say which servers a machine talks to, on
 * what port, from which process and how much — the same class of record as a
 * node's flows and a renewal's source address, which are auditor-only already.
 * A `user` is refused with 403.
 *
 * **Scoped as `GET /realms/:realmId/telemetry` is**: the realm by its id (404
 * if there is none), and the active nodes in it — that realm's own, not its
 * sub-realms'. A node revoked since is not read.
 */
@Controller('realms/:realmId/inventory')
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  /** Coverage, the summary, the services worst first, changes and the trend. */
  @Get()
  @Roles(GuardianRole.Auditor)
  view(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Query() query: InventoryQueryDto,
  ): Promise<InventoryView> {
    return this.inventory.inventory(realmId, withDefaults(query));
  }

  /** Every active node: whether it observes, and what it reported. */
  @Get('machines')
  @Roles(GuardianRole.Auditor)
  machines(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Query() query: InventoryQueryDto,
  ): Promise<MachineView[]> {
    return this.inventory.machines(realmId, withDefaults(query));
  }

  /**
   * The migration plan over every pair in scope, uncapped: its steps in
   * order, each with its pairs' ids, and what the other policy would move.
   */
  @Get('plan')
  @Roles(GuardianRole.Auditor)
  plan(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Query() query: InventoryQueryDto,
  ): Promise<PlanView> {
    return this.inventory.plan(realmId, withDefaults(query));
  }

  /** One service pair in full: why, the evidence, and who saw it. 404 out of scope. */
  @Get('services/:id')
  @Roles(GuardianRole.Auditor)
  service(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id') id: string,
    @Query() query: InventoryQueryDto,
  ): Promise<ServiceDetail> {
    return this.inventory.service(realmId, id, withDefaults(query));
  }

  /** The inventory as a CycloneDX 1.6 CBOM, to save. */
  @Get('cbom')
  @Roles(GuardianRole.Auditor)
  async cbom(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Query() query: InventoryQueryDto,
  ): Promise<StreamableFile> {
    const { realm, bom } = await this.inventory.cbom(
      realmId,
      withDefaults(query),
    );

    return attachment({
      body: JSON.stringify(bom, null, 2),
      type: 'application/vnd.cyclonedx+json',
      name: `${filename(realm.name)}-cbom.json`,
    });
  }

  /** The inventory as CSV, one line per service pair, to save. */
  @Get('csv')
  @Roles(GuardianRole.Auditor)
  async csv(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Query() query: InventoryQueryDto,
  ): Promise<StreamableFile> {
    const { realm, csv } = await this.inventory.csv(
      realmId,
      withDefaults(query),
    );

    return attachment({
      body: csv,
      type: 'text/csv; charset=utf-8',
      name: `${filename(realm.name)}-inventory.csv`,
    });
  }
}

/** `pqc-<realm>-<date>`, in characters no header or file system minds. */
function filename(realm: string): string {
  return `pqc-${slug(realm)}-${new Date().toISOString().slice(0, 10)}`;
}

/**
 * The inventory across every realm this guardian holds: `GET /inventory/cbom`,
 * one CycloneDX 1.6 BOM, each realm a platform and its services its own.
 */
@Controller('inventory')
export class AllRealmsInventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @Get('cbom')
  @Roles(GuardianRole.Auditor)
  async cbom(@Query() query: InventoryQueryDto): Promise<StreamableFile> {
    const bom = await this.inventory.allRealmsCbom(withDefaults(query));
    return attachment({
      body: JSON.stringify(bom, null, 2),
      type: 'application/vnd.cyclonedx+json',
      name: `${filename('all realms')}-cbom.json`,
    });
  }
}
