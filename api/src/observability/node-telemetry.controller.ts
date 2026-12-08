import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

import { CurrentUser, Roles, ServiceScope } from '../auth/decorators';
import { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import { RealmService } from '../realm/realm.service';
import {
  MAX_REALM_FLOWS,
  WINDOWS,
  FlowsService,
  type CircuitRow,
  type FlowRow,
  type FlowWindow,
  type RealmFlowRow,
} from './flows.service';
import { InBandTelemetry, type InBandAnswer } from './in-band.telemetry';
import { RANGES, type Range } from './node-metrics.catalogue';
import {
  NodeMetricsService,
  type NodeHistoryView,
} from './node-metrics.service';
import { AdminNodeService, type InBandState } from './admin-node.service';
import { fromStore, type StoreState as Store } from './prometheus.client';

export class HistoryQueryDto {
  @IsOptional()
  @IsIn(Object.keys(RANGES))
  range?: Range;
}

export class FlowsQueryDto {
  @IsOptional()
  @IsIn(Object.keys(WINDOWS))
  window?: FlowWindow;
}

/** A realm's flows: the window, and how many of the largest. */
export class RealmFlowsQueryDto extends FlowsQueryDto {
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? Number(value) : value,
  )
  @IsInt()
  @Min(1)
  @Max(MAX_REALM_FLOWS)
  top?: number;
}

/**
 * One node's telemetry in full, for its panel: its own in-band answer, its
 * history from Prometheus, and its flows.
 *
 * In-band and history are `user`, like the rest of telemetry: counters and
 * status, never peers or traffic. **Flows are `auditor`**: they say who a node
 * talks to, on what port and how much — the same class of record as a
 * renewal's source address, which is auditor-only already.
 */
@Controller('realms/:realmId')
export class NodeTelemetryController {
  constructor(
    private readonly realms: RealmService,
    private readonly nodes: ConfluxNodeService,
    private readonly adminNodes: AdminNodeService,
    private readonly inBand: InBandTelemetry,
    private readonly metrics: NodeMetricsService,
    private readonly flowRecords: FlowsService,
    private readonly realmAccess: RealmAccessService,
  ) {}

  /** The admin node's last answer from this node, whole. */
  @Get('nodes/:id/in-band')
  @Roles(GuardianRole.User, GuardianRole.Auditor)
  @ServiceScope('telemetry:read')
  async answer(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<{
    inBand: { state: InBandState; reason: string | null };
    askedAt: string | null;
    failure: string | null;
    answer: InBandAnswer | null;
  }> {
    await this.realmAccess.assertNodeAccess(realmId, id, user);
    const [realm, node] = await Promise.all([
      this.realms.findOne(realmId),
      this.nodes.findOne(realmId, id),
    ]);
    const report = this.inBand.reportOf(node.id);

    return {
      inBand: this.adminNodes.stateOf(realm),
      askedAt: report?.askedAt.toISOString() ?? null,
      failure: report?.failure ?? null,
      answer: report?.answer ?? null,
    };
  }

  /** Every chart in the catalogue, over one range. */
  @Get('nodes/:id/metrics')
  @Roles(GuardianRole.User, GuardianRole.Auditor)
  @ServiceScope('telemetry:read')
  async history(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Query() query: HistoryQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<{ prometheus: Store } & Partial<NodeHistoryView>> {
    await this.realmAccess.assertNodeAccess(realmId, id, user);
    const range = query.range ?? '1h';

    // By the id in the path, beside the lookup: a node in another realm is
    // still a 404, and what the store said about it is dropped.
    const [, history] = await Promise.all([
      this.nodes.findOne(realmId, id),
      fromStore(this.metrics.configured(), () =>
        this.metrics.history(id, range),
      ),
    ]);

    return history;
  }

  /** The node's flows, and the circuits it relayed. Auditor and Manager (for their realms). */
  @Get('nodes/:id/flows')
  @Roles(GuardianRole.Auditor, GuardianRole.Manager)
  @ServiceScope('telemetry:read')
  async flows(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Query() query: FlowsQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<
    { prometheus: Store; exportsFlows: boolean; window: FlowWindow } & Partial<{
      flows: FlowRow[];
      circuits: CircuitRow[];
      total: number;
    }>
  > {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    const window = query.window ?? '1h';
    const [node, answered] = await Promise.all([
      this.nodes.findOne(realmId, id),
      fromStore(this.flowRecords.configured(), () =>
        this.flowRecords.flows(id, window),
      ),
    ]);

    // Said rather than inferred from an empty table: a node whose manifest
    // asked for no flows is not a node with no traffic. The rows come back
    // either way — a machine's conflux.json can turn flows on after it was
    // commissioned, and what arrived is what arrived.
    return { ...answered, exportsFlows: node.flows, window };
  }

  /**
   * The realm's largest flows across every member, a flow between two members
   * counted once. Auditor and above, as a node's flows are.
   */
  @Get('flows')
  @Roles(GuardianRole.Auditor, GuardianRole.Manager)
  @ServiceScope('telemetry:read')
  async realmFlows(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Query() query: RealmFlowsQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<
    { prometheus: Store; window: FlowWindow } & Partial<{
      flows: RealmFlowRow[];
    }>
  > {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    const window = query.window ?? '1h';
    // Side by side: the realm's 404 still wins, and one that exists costs one
    // round trip.
    const [, members] = await Promise.all([
      this.realms.findOne(realmId),
      this.nodes.roster(realmId, 'active'),
    ]);
    const answered = await fromStore(this.flowRecords.configured(), () =>
      this.flowRecords.realm(members, window, query.top ?? 100),
    );
    return { ...answered, window };
  }

  /** A realm's last hour, summed across its nodes, for the live card. */
  @Get('telemetry/hour')
  @Roles(GuardianRole.User, GuardianRole.Auditor)
  @ServiceScope('telemetry:read')
  async hour(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @CurrentUser() user: GuardianPrincipal,
  ) {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    const ownedBy = this.realmAccess.ownedNodeFilter(user);
    // The realm's nodes as the database has them, beside the realm: one that
    // does not exist is a 404 rather than an empty hour.
    const [, nodes] = await Promise.all([
      this.realms.findOne(realmId),
      ownedBy
        ? this.nodes.findAll(realmId, 'active', ownedBy)
        : this.nodes.roster(realmId, 'active'),
    ]);

    return fromStore(this.metrics.configured(), () =>
      this.metrics.realmHour(nodes.map((node) => node.id)),
    );
  }

  /**
   * Each of the realm's nodes' connections over one range, by node id, for
   * the lines on the Telemetry page's rows: one read for the realm, never one
   * a node.
   */
  @Get('telemetry/series')
  @Roles(GuardianRole.User, GuardianRole.Auditor)
  @ServiceScope('telemetry:read')
  async series(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Query() query: HistoryQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<
    { prometheus: Store; range: Range } & Partial<{
      nodes: Record<string, [number, number][]>;
    }>
  > {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    const range = query.range ?? '1h';
    const ownedBy = this.realmAccess.ownedNodeFilter(user);
    // As the hour is read: the realm's 404 first, its nodes as the database
    // has them.
    const [, nodes] = await Promise.all([
      this.realms.findOne(realmId),
      ownedBy
        ? this.nodes.findAll(realmId, 'active', ownedBy)
        : this.nodes.roster(realmId, 'active'),
    ]);
    const answered = await fromStore(this.metrics.configured(), () =>
      this.metrics.realmSeries(
        nodes.map((node) => node.id),
        range,
      ),
    );
    return { ...answered, range };
  }
}
