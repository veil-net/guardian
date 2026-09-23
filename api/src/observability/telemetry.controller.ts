import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';

import { Roles } from '../auth/decorators';
import { GuardianRole } from '../auth/roles';
import { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import { toNodeView, type NodeView } from '../conflux-node/conflux-node.dto';
import { RealmService } from '../realm/realm.service';
import { TelemetryService, type NodeTelemetry } from './telemetry.service';

/** A node, and what it is reporting. */
export interface NodeStateView {
  node: NodeView;
  telemetry: NodeTelemetry;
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
 * **Nested under an overlay realm, like nodes are**, because a node has no
 * meaning outside one and the query that answers a fleet page is scoped by
 * overlay realm anyway. There is deliberately no unscoped `/telemetry`: a
 * listing across every overlay realm at once is a page nothing asks for, and it
 * would be the one route here whose cost grows with the whole deployment rather
 * than with one realm.
 */
@Controller('realms/:realmId')
export class TelemetryController {
  constructor(
    private readonly telemetry: TelemetryService,
    private readonly nodes: ConfluxNodeService,
    private readonly realms: RealmService,
  ) {}

  /**
   * Every active node in a realm, with whatever it has reported.
   *
   * **Nodes come from the database and telemetry is joined onto them**, never
   * the other way round. A node that has never reported has to appear — it is
   * the one an operator is looking for — and a listing built from the metrics
   * store would contain exactly the machines that are fine.
   */
  @Get('telemetry')
  @Roles(GuardianRole.User)
  async realm(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
  ): Promise<{ configured: boolean; nodes: NodeStateView[] }> {
    const realm = await this.realms.findOne(realmId);
    const nodes = await this.nodes.findAll(realmId, 'active');

    if (!this.telemetry.configured()) {
      // Reported rather than refused. A deployment with no collector is a
      // supported one, and an error here would make it indistinguishable from a
      // metrics store that is down.
      return {
        configured: false,
        nodes: nodes.map((node) => ({
          node: toNodeView(node),
          telemetry: nothing(),
        })),
      };
    }

    const reported = await this.telemetry.forRealm(realm.realmId);

    return {
      configured: true,
      nodes: nodes.map((node) => ({
        node: toNodeView(node),
        telemetry: reported.get(node.id) ?? nothing(),
      })),
    };
  }

  @Get('nodes/:id/telemetry')
  @Roles(GuardianRole.User)
  async node(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<{ configured: boolean } & NodeStateView> {
    const node = await this.nodes.findOne(realmId, id);

    if (!this.telemetry.configured()) {
      return {
        configured: false,
        node: toNodeView(node),
        telemetry: nothing(),
      };
    }

    return {
      configured: true,
      node: toNodeView(node),
      telemetry: await this.telemetry.forNode(node.id),
    };
  }
}

const nothing = (): NodeTelemetry => ({
  reporting: false,
  lastSeen: null,
  connections: null,
  peersKnown: null,
  neighbours: null,
  reachability: null,
  overlayMtuBytes: null,
  routesServed: null,
  relayCircuits: null,
});
