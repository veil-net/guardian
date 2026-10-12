import {
  HttpException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';

import type { BlockedPeer } from '../anchor/gen/anchor/v1/node';
import { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import type { ControlAction, NodeRow } from '../database/schema';
import { AdminNodeService } from '../observability/admin-node.service';
import { RealmService } from '../realm/realm.service';
import { controlError } from './control.errors';
import {
  ControlEventsService,
  type ControlActor,
} from './control-events.service';
import type { BlockView, BlockedView } from './realm-control.dto';

/**
 * What an operator does to a node, through its realm's admin node.
 *
 * Every action takes the same road: find the node in its realm, give the
 * realm's admin node the one power the action needs for the length of it
 * (`AdminNodeService.withPower`), send the order or publish the entry, and
 * record what happened — refusals and failures included — before answering.
 */
@Injectable()
export class RealmControlService {
  constructor(
    private readonly realms: RealmService,
    private readonly nodes: ConfluxNodeService,
    private readonly adminNodes: AdminNodeService,
    private readonly events: ControlEventsService,
  ) {}

  /**
   * Blocks a node: every member of its realm treats it as an outsider until
   * `notAfter`, or until it is unblocked. A block is the realm's, not the
   * node's — it needs no connection to the machine, and takes effect whether
   * the machine is running or not. A revoked node may be blocked: that is how
   * its remaining window is closed.
   */
  async block(
    realmId: string,
    nodeId: string,
    options: { reason: string; notAfter: Date | null },
    actor: ControlActor,
  ): Promise<BlockedView> {
    const node = await this.node(realmId, nodeId);
    const details = {
      reason: options.reason,
      notAfter: options.notAfter?.toISOString() ?? null,
    };

    const { reached } = await this.act(
      { realmId, node, action: 'blocked', details, actor },
      () =>
        this.adminNodes.withPower(realmId, 'block', (client) =>
          client.blockPeer(
            node.anchorId,
            {
              reason: options.reason,
              notAfterUnixNanos: options.notAfter
                ? BigInt(options.notAfter.getTime()) * 1_000_000n
                : 0n,
            },
            SPREAD_MS,
          ),
        ),
      (answer) => ({ reached: answer.reached }),
    );

    return {
      nodeId: node.id,
      anchorId: node.anchorId,
      reason: options.reason,
      until: details.notAfter,
      reached,
    };
  }

  /** Lifts a block, whoever issued it. The node is a member again as the unblock spreads. */
  async unblock(
    realmId: string,
    nodeId: string,
    actor: ControlActor,
  ): Promise<{ nodeId: string; reached: number }> {
    const node = await this.node(realmId, nodeId);

    const { reached } = await this.act(
      { realmId, node, action: 'unblocked', details: {}, actor },
      () =>
        this.adminNodes.withPower(realmId, 'block', (client) =>
          client.unblockPeer(node.anchorId, SPREAD_MS),
        ),
      (answer) => ({ reached: answer.reached }),
    );

    return { nodeId: node.id, reached };
  }

  /**
   * Every block in force in a realm, as the realm's admin node holds them,
   * matched to this guardian's nodes. Reading needs no power. A block of an
   * anchor this guardian did not commission — one issued with the CLI, of a
   * member nobody here knows — is listed with no node.
   */
  async blocks(realmId: string): Promise<BlockView[]> {
    await this.realms.findOne(realmId);

    const client = this.adminNodes.adminNodeFor(realmId);
    if (!client) {
      const { reason } = this.adminNodes.stateOf({
        id: realmId,
        status: 'active',
      });
      throw new ServiceUnavailableException(
        `The admin node of this realm is not running${reason ? `: ${reason}` : ''}, ` +
          'so the blocks it holds cannot be read.',
      );
    }

    const [{ blocks }, rows] = await Promise.all([
      client.listBlocks(),
      this.nodes.findAll(realmId),
    ]);
    const byAnchor = new Map(rows.map((row) => [row.anchorId, row]));

    return blocks.map((block) => toBlockView(block, byAnchor.get(block.peer)));
  }

  /** The node, in its realm, whatever its status. */
  private async node(realmId: string, nodeId: string): Promise<NodeRow> {
    await this.realms.findOne(realmId);

    return this.nodes.findOne(realmId, nodeId);
  }

  /**
   * Runs one action and records it: `done` with what anchor answered, or
   * `refused` (a rule held, 4xx) or `failed` (5xx) with anchor's own words —
   * and answers the operator in those words too.
   */
  private async act<A, R extends Record<string, unknown>>(
    entry: {
      realmId: string;
      node: NodeRow;
      action: ControlAction;
      details: Record<string, unknown>;
      actor: ControlActor;
    },
    run: () => Promise<A>,
    summarise: (answer: A) => R,
  ): Promise<R> {
    let answer: A;
    try {
      answer = await run();
    } catch (error) {
      const mapped = controlError(error);
      const refused =
        mapped instanceof HttpException && mapped.getStatus() < 500;
      await this.events.record({
        actor: entry.actor,
        realmId: entry.realmId,
        nodeId: entry.node.id,
        action: entry.action,
        outcome: refused ? 'refused' : 'failed',
        details: entry.details,
        message: mapped instanceof Error ? mapped.message : String(mapped),
      });
      throw mapped;
    }

    const summary = summarise(answer);
    await this.events.record({
      actor: entry.actor,
      realmId: entry.realmId,
      nodeId: entry.node.id,
      action: entry.action,
      outcome: 'done',
      details: { ...entry.details, ...summary },
    });

    return summary;
  }
}

/**
 * How long a block or an unblock is given to spread. anchor answers once the
 * entry has gone down its spreading tree, a hop at most per level, and hands
 * it to any member it could not reach when that member is next heard from.
 */
const SPREAD_MS = 60_000;

function toBlockView(block: BlockedPeer, node: NodeRow | undefined): BlockView {
  return {
    anchorId: block.peer,
    nodeId: node?.id ?? null,
    nodeName: node?.name ?? null,
    issuer: block.issuer,
    since: nanosToIso(block.sinceUnixNanos),
    until: block.notAfterUnixNanos ? nanosToIso(block.notAfterUnixNanos) : null,
    reason: block.reason,
  };
}

function nanosToIso(nanos: bigint): string {
  return new Date(Number(nanos / 1_000_000n)).toISOString();
}
