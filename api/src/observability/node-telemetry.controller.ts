import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  ServiceUnavailableException,
} from '@nestjs/common';
import { IsIn, IsOptional } from 'class-validator';

import { Roles } from '../auth/decorators';
import { GuardianRole } from '../auth/roles';
import { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import { RealmService } from '../realm/realm.service';
import {
  WINDOWS,
  FlowsService,
  type CircuitRow,
  type FlowRow,
  type FlowWindow,
} from './flows.service';
import { InBandTelemetry, type InBandAnswer } from './in-band.telemetry';
import { RANGES, type Range } from './node-metrics.catalogue';
import {
  NodeMetricsService,
  type NodeHistoryView,
} from './node-metrics.service';
import { AdminNodeService, type InBandState } from './admin-node.service';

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

/** Where the store stands: see `TelemetrySources`. */
type Store = 'ok' | 'down' | 'none';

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
  ) {}

  /** The admin node's last answer from this node, whole. */
  @Get('nodes/:id/in-band')
  @Roles(GuardianRole.User)
  async answer(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<{
    inBand: { state: InBandState; reason: string | null };
    askedAt: string | null;
    failure: string | null;
    answer: InBandAnswer | null;
  }> {
    const realm = await this.realms.findOne(realmId);
    const node = await this.nodes.findOne(realmId, id);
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
  @Roles(GuardianRole.User)
  async history(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Query() query: HistoryQueryDto,
  ): Promise<{ prometheus: Store } & Partial<NodeHistoryView>> {
    const node = await this.nodes.findOne(realmId, id);
    const range = query.range ?? '1h';

    return this.fromStore(this.metrics.configured(), () =>
      this.metrics.history(node.id, range),
    );
  }

  /** The node's flows, and the circuits it relayed. Auditor and above. */
  @Get('nodes/:id/flows')
  @Roles(GuardianRole.Auditor)
  async flows(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Query() query: FlowsQueryDto,
  ): Promise<
    { prometheus: Store; exportsFlows: boolean; window: FlowWindow } & Partial<{
      flows: FlowRow[];
      circuits: CircuitRow[];
      total: number;
    }>
  > {
    const node = await this.nodes.findOne(realmId, id);
    const window = query.window ?? '1h';
    const answered = await this.fromStore(this.flowRecords.configured(), () =>
      this.flowRecords.flows(node.id, window),
    );

    // Said rather than inferred from an empty table: a node whose manifest
    // asked for no flows is not a node with no traffic. The rows come back
    // either way — a machine's conflux.json can turn flows on after it was
    // commissioned, and what arrived is what arrived.
    return { ...answered, exportsFlows: node.flows, window };
  }

  /** A realm's last hour, summed across its nodes, for the live card. */
  @Get('telemetry/hour')
  @Roles(GuardianRole.User)
  async hour(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
  ) {
    const realm = await this.realms.findOne(realmId);

    return this.fromStore(this.metrics.configured(), () =>
      this.metrics.realmHour(realm.realmId),
    );
  }

  /** A store that is down or absent is a state to show, not a failure. */
  private async fromStore<T extends object>(
    configured: boolean,
    read: () => Promise<T>,
  ): Promise<{ prometheus: Store } & Partial<T>> {
    if (!configured)
      return { prometheus: 'none' } as { prometheus: Store } & Partial<T>;

    try {
      return { prometheus: 'ok', ...(await read()) };
    } catch (error) {
      if (error instanceof ServiceUnavailableException) {
        return { prometheus: 'down' } as { prometheus: Store } & Partial<T>;
      }
      throw error;
    }
  }
}
