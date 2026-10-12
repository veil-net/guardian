import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  ServiceUnavailableException,
} from '@nestjs/common';

import { Roles } from '../auth/decorators';
import { GuardianRole } from '../auth/roles';
import { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import { toNodeView, type NodeView } from '../conflux-node/conflux-node.dto';
import { RealmService } from '../realm/realm.service';
import { InBandTelemetry } from './in-band.telemetry';
import { AdminNodeService, type InBandState } from './admin-node.service';
import { mergeTelemetry, type NodeTelemetryView } from './telemetry.merge';
import { TelemetryService, type NodeTelemetry } from './telemetry.service';

/** A node, and what it is reporting. */
export interface NodeStateView {
  node: NodeView;
  telemetry: NodeTelemetryView;
}

/** Where each source stands, beside what they said. */
export interface TelemetrySources {
  /**
   * The OTLP path's store: `ok`, `down` when it did not answer, `none` when no
   * store is configured. Down is reported rather than refused, because in-band
   * figures stand on their own.
   */
  prometheus: 'ok' | 'down' | 'none';

  /** The realm's admin node: see `InBandState`. */
  inBand: { state: InBandState; reason: string | null };
}

/**
 * What the fleet is doing, for an operator to read.
 *
 * `user`, which through the composites is every tier — and it is the tier this
 * is *for*: somebody who deployed a machine needs to see whether it came up.
 * It carries counters and a reachability classification, and anchor is emphatic
 * that what an anchor reports about itself is its own counters and never its
 * peers, its traffic or anything it is carrying.
 *
 * **Two sources, one answer per node.** The realm's admin node asks every member
 * in-band, and the node's OTLP export lands in Prometheus; a fresh in-band
 * answer wins, and OTLP fills in otherwise (see `mergeTelemetry`).
 *
 * **Nested under an overlay realm, like nodes are**, because a node has no
 * meaning outside one and both sources are scoped by realm anyway — an
 * admin node only reaches its own. There is deliberately no unscoped
 * `/telemetry`: a listing across every overlay realm at once is a page nothing
 * asks for, and it would be the one route here whose cost grows with the whole
 * deployment rather than with one realm.
 */
@Controller('realms/:realmId')
export class TelemetryController {
  constructor(
    private readonly telemetry: TelemetryService,
    private readonly inBand: InBandTelemetry,
    private readonly adminNodes: AdminNodeService,
    private readonly nodes: ConfluxNodeService,
    private readonly realms: RealmService,
  ) {}

  /**
   * Every active node in a realm, with whatever it has reported.
   *
   * **Nodes come from the database and telemetry is joined onto them**, never
   * the other way round. A node that has never reported has to appear — it is
   * the one an operator is looking for — and a listing built from either
   * source would contain exactly the machines that are fine.
   */
  @Get('telemetry')
  @Roles(GuardianRole.User)
  async realm(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
  ): Promise<TelemetrySources & { nodes: NodeStateView[] }> {
    const realm = await this.realms.findOne(realmId);
    const nodes = await this.nodes.findAll(realmId, 'active');
    const { prometheus, reported } = await this.otlp(() =>
      this.telemetry.forRealm(realm.realmId),
    );

    return {
      prometheus,
      inBand: this.adminNodes.stateOf(realm),
      nodes: nodes.map((node) => ({
        node: toNodeView(node),
        telemetry: mergeTelemetry(
          reported.get(node.id) ?? null,
          this.inBand.reportOf(node.id),
          Date.now(),
          this.inBand.freshMs,
        ),
      })),
    };
  }

  @Get('nodes/:id/telemetry')
  @Roles(GuardianRole.User)
  async node(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<TelemetrySources & NodeStateView> {
    const realm = await this.realms.findOne(realmId);
    const node = await this.nodes.findOne(realmId, id);
    const { prometheus, reported } = await this.otlp(
      async () => new Map([[node.id, await this.telemetry.forNode(node.id)]]),
    );

    return {
      prometheus,
      inBand: this.adminNodes.stateOf(realm),
      node: toNodeView(node),
      telemetry: mergeTelemetry(
        reported.get(node.id) ?? null,
        this.inBand.reportOf(node.id),
        Date.now(),
        this.inBand.freshMs,
      ),
    };
  }

  /**
   * The OTLP side, and where its store stands. A deployment with no store is a
   * supported one, and a store that is down no longer fails the route: the
   * in-band figures are still worth showing.
   */
  private async otlp(read: () => Promise<Map<string, NodeTelemetry>>): Promise<{
    prometheus: TelemetrySources['prometheus'];
    reported: Map<string, NodeTelemetry>;
  }> {
    if (!this.telemetry.configured()) {
      return { prometheus: 'none', reported: new Map() };
    }

    try {
      return { prometheus: 'ok', reported: await read() };
    } catch (error) {
      if (error instanceof ServiceUnavailableException) {
        return { prometheus: 'down', reported: new Map() };
      }
      throw error;
    }
  }
}
