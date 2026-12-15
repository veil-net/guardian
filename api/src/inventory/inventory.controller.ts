import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Put,
  Query,
  StreamableFile,
} from '@nestjs/common';

import { CurrentUser, RequirePermission } from '../auth/decorators';
import { RealmAccessService } from '../auth/realm-access.service';
import { highest, type GuardianPrincipal } from '../auth/roles';
import { CurrentActor, type Actor } from '../common/actor';
import { attachment } from '../common/files';
import {
  PublishAgentPlanDto,
  PublishNarrativeDto,
  ReportQueryDto,
} from './agent-plan.dto';
import {
  AgentPlanService,
  type AgentPlanView,
  type NarrativeView,
} from './agent-plan.service';
import {
  InventoryQueryDto,
  withDefaults,
  type InventoryView,
  type MachineView,
  type ServiceDetail,
} from './inventory.dto';
import type { PlanView } from './inventory.plan';
import { InventoryService } from './inventory.service';
import { exportName, type ReadinessReport } from './report';
import { type ReportPki, ReportService } from './report.service';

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
  constructor(
    private readonly inventory: InventoryService,
    private readonly reports: ReportService,
    private readonly agentPlans: AgentPlanService,
    private readonly realmAccess: RealmAccessService,
  ) {}

  /** Coverage, the summary, the services worst first, changes and the trend. */
  @Get()
  @RequirePermission('inventory:read')
  async view(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Query() query: InventoryQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<InventoryView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return this.inventory.inventory(realmId, withDefaults(query));
  }

  /** Every active node: whether it observes, and what it reported. */
  @Get('machines')
  @RequirePermission('inventory:read')
  async machines(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Query() query: InventoryQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<MachineView[]> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return this.inventory.machines(realmId, withDefaults(query));
  }

  /**
   * The migration plan over every pair in scope, uncapped: its steps in
   * order, each with its pairs' ids, and what the other policy would move.
   */
  @Get('plan')
  @RequirePermission('inventory:read')
  async plan(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Query() query: InventoryQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<PlanView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return this.inventory.plan(realmId, withDefaults(query));
  }

  /**
   * The newest AI agent's analysis of the plan, on top of the computed one
   * (its steps by their keys), with how many services changed since; null
   * when no agent wrote one.
   */
  @Get('plan/agent')
  @RequirePermission('inventory:read')
  async agentPlan(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<{ plan: AgentPlanView | null }> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return { plan: await this.agentPlans.plan(realmId) };
  }

  /**
   * An agent publishes its analysis of the plan: a service account holding
   * `inventory:write` and operating the realm, never a person; each step a
   * computed step's key.
   */
  @Put('plan/agent')
  @RequirePermission('inventory:write')
  async publishAgentPlan(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Body() body: PublishAgentPlanDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<{ plan: AgentPlanView }> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return { plan: await this.agentPlans.publishPlan(realmId, user, body) };
  }

  /** The newest sections an agent wrote for the realm's readiness report, or null. */
  @Get('report/narrative')
  @RequirePermission('inventory:read')
  async narrative(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<{ narrative: NarrativeView | null }> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return { narrative: await this.agentPlans.narrative(realmId) };
  }

  /** An agent publishes its sections for the realm's readiness report. */
  @Put('report/narrative')
  @RequirePermission('inventory:write')
  async publishNarrative(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Body() body: PublishNarrativeDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<{ narrative: NarrativeView }> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return {
      narrative: await this.agentPlans.publishNarrative(realmId, user, body),
    };
  }

  /** One service pair in full: why, the evidence, and who saw it. 404 out of scope. */
  @Get('services/:id')
  @RequirePermission('inventory:read')
  async service(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id') id: string,
    @Query() query: InventoryQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<ServiceDetail> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return this.inventory.service(realmId, id, withDefaults(query));
  }

  /**
   * The realm's readiness report, as one document; recorded, under the id
   * it carries, before it is answered. With the AI agent's newest sections,
   * unless `narrative=none` asks for the computed report alone.
   */
  @Get('report')
  @RequirePermission('inventory:read')
  async report(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Query() query: ReportQueryDto,
    @CurrentActor() actor: Actor,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<ReadinessReport> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    const includeGlobal =
      !(await this.realmAccess.isScopedManager(user)) &&
      (!this.realmAccess.isServiceAccount(user) || user.realmScope === 'all');
    return this.reports.report(
      realmId,
      withDefaults(query),
      actor,
      highest(user.roles),
      {
        includeGlobal,
        pki: pkiOf(this.realmAccess, user, includeGlobal),
        narrative: query.narrative !== 'none',
      },
    );
  }

  /** The inventory as a CycloneDX 1.6 CBOM, to save. */
  @Get('cbom')
  @RequirePermission('inventory:read')
  async cbom(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Query() query: InventoryQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<StreamableFile> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    const { realm, bom } = await this.inventory.cbom(
      realmId,
      withDefaults(query),
    );

    return attachment({
      body: JSON.stringify(bom, null, 2),
      type: 'application/vnd.cyclonedx+json',
      name: `${exportName(realm.name, new Date())}-cbom.json`,
    });
  }

  /** The inventory as CSV, one line per service pair, to save. */
  @Get('csv')
  @RequirePermission('inventory:read')
  async csv(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Query() query: InventoryQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<StreamableFile> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    const { realm, csv } = await this.inventory.csv(
      realmId,
      withDefaults(query),
    );

    return attachment({
      body: csv,
      type: 'text/csv; charset=utf-8',
      name: `${exportName(realm.name, new Date())}-inventory.csv`,
    });
  }
}

/**
 * The inventory across every realm this guardian holds: `GET /inventory/cbom`,
 * one CycloneDX 1.6 BOM, each realm a platform and its services its own; and
 * `GET /inventory/report`, every active realm's readiness report in one.
 */
@Controller('inventory')
export class AllRealmsInventoryController {
  constructor(
    private readonly inventory: InventoryService,
    private readonly reports: ReportService,
    private readonly agentPlans: AgentPlanService,
    private readonly realmAccess: RealmAccessService,
  ) {}

  /** The newest sections an agent wrote for every realm's readiness report, or null. */
  @Get('report/narrative')
  @RequirePermission('inventory:read')
  async narrative(
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<{ narrative: NarrativeView | null }> {
    await this.realmAccess.assertAllRealms(
      user,
      'Cross-realm inventory requires access to all realms.',
    );
    return { narrative: await this.agentPlans.narrative(null) };
  }

  /** An agent publishes its sections for every realm's readiness report. */
  @Put('report/narrative')
  @RequirePermission('inventory:write')
  async publishNarrative(
    @Body() body: PublishNarrativeDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<{ narrative: NarrativeView }> {
    await this.realmAccess.assertAllRealms(
      user,
      'Cross-realm inventory requires access to all realms.',
    );
    return {
      narrative: await this.agentPlans.publishNarrative(null, user, body),
    };
  }

  /** Every realm's report; `narrative=none` as for one realm's. */
  @Get('report')
  @RequirePermission('inventory:read')
  async report(
    @Query() query: ReportQueryDto,
    @CurrentActor() actor: Actor,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<ReadinessReport> {
    await this.realmAccess.assertAllRealms(
      user,
      'Cross-realm inventory requires access to all realms.',
    );
    return this.reports.report(
      null,
      withDefaults(query),
      actor,
      highest(user.roles),
      {
        pki: pkiOf(this.realmAccess, user, true),
        narrative: query.narrative !== 'none',
      },
    );
  }

  @Get('cbom')
  @RequirePermission('inventory:read')
  async cbom(
    @Query() query: InventoryQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<StreamableFile> {
    await this.realmAccess.assertAllRealms(
      user,
      'Cross-realm CBOM requires access to all realms.',
    );
    const bom = await this.inventory.allRealmsCbom(withDefaults(query));
    return attachment({
      body: JSON.stringify(bom, null, 2),
      type: 'application/vnd.cyclonedx+json',
      name: `${exportName('all realms', new Date())}-cbom.json`,
    });
  }
}

/**
 * Whose TLS endpoints and certificates a report lists: everyone's to an admin
 * or an auditor, whatever realms it covers, as their PKI pages do; a
 * manager's own to them; and a service account's as it reads the stack:
 * everyone's only with every realm (`includeGlobal`), none otherwise.
 */
function pkiOf(
  realmAccess: RealmAccessService,
  user: GuardianPrincipal,
  includeGlobal: boolean,
): ReportPki {
  if (realmAccess.isServiceAccount(user)) return includeGlobal ? 'all' : 'none';
  return realmAccess.readsEveryone(user) ? 'all' : { madeBy: user.subject };
}
