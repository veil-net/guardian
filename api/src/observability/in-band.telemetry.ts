import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { anchorReason, isServiceError } from '../anchor/anchor.errors';
import { Reachability, Reason } from '../anchor/gen/anchor/v1/common';
import {
  RouteState,
  type CollectTelemetryResponse,
} from '../anchor/gen/anchor/v1/node';
import type { GuardianConfig } from '../config/guardian.config';
import { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import { GuardianService } from '../guardian/guardian.service';
import type { AdminNodeClient } from './admin-node.client';
import { AdminNodeService } from './admin-node.service';

/** What a member said about itself, the last time it was asked and answered. */
export interface InBandReading {
  at: Date;
  uptimeSeconds: number;
  connections: number;
  peersKnown: number;
  /** anchor's reachability classification, as the enum's number. */
  reachability: number | null;
  overlayMtuBytes: number | null;
  routesServed: number;
  neighbours: number | null;
  relayCircuits: number | null;
}

/** One of the member's own samples, as it reported it. */
export interface InBandSample {
  name: string;
  /** Its labels, as a map: anchor sends them as alternating key and value. */
  labels: Record<string, string>;
  kind: 'counter' | 'gauge' | 'observations';
  /** The counter's total since the anchor started, or the gauge's value. */
  value: number | null;
  /** count, sum, min and max of the observed values, for an observation. */
  observations: { count: number; sum: number; min: number; max: number } | null;
}

/** One network in the member's routing table. */
export interface InBandRoute {
  prefix: string;
  via: string[];
  state: 'served' | 'accepted' | 'refused' | 'unknown';
  reason: string;
}

/**
 * The whole of a member's answer, as the panel shows it: its status, every
 * sample it sent — up to 512, unlabelled first — and its routes.
 */
export interface InBandAnswer {
  at: string;
  uptimeSeconds: number;
  peersKnown: number;
  connections: number;
  reachability: number | null;
  mtu: number | null;
  /** The answer was trimmed to fit one frame; some samples or routes are missing. */
  truncated: boolean;
  samples: InBandSample[];
  routes: InBandRoute[];
}

/** The last answer, and why the last attempt failed if it did. */
export interface InBandReport {
  reading: InBandReading | null;
  /** The last answer whole, for the node's own panel. */
  answer: InBandAnswer | null;
  /** When the last attempt was made, answered or not. */
  askedAt: Date;
  /** Why the last attempt failed, or null when it was answered. */
  failure: string | null;
}

/**
 * Asks every member of every observed realm how it is, on a timer, and keeps
 * the answers.
 *
 * **A pull, so the route never fans out.** The console polls its telemetry page
 * every fifteen seconds; ordering a report from each node per page load would
 * multiply orders by viewers. This asks each active node once a round --
 * `GUARDIAN_INBAND_INTERVAL_SECONDS`, 30 by default -- and the routes read
 * what came back.
 *
 * An order goes on a connection the admin node holds or along a relayed route,
 * and dials nothing. A member it has no route to answers
 * `REASON_ORDER_UNREACHABLE`, and is asked to connect so the next tick finds a
 * path.
 */
@Injectable()
export class InBandTelemetry
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(InBandTelemetry.name);

  /** By node id. */
  private readonly reports = new Map<string, InBandReport>();
  /** Last observed realm id per node, for pruning archived realms on tick. */
  private readonly nodeRealm = new Map<string, string>();

  private timer?: NodeJS.Timeout;
  private stopped = false;

  /** How long a round is. */
  private readonly tickMs: number;

  constructor(
    private readonly adminNodes: AdminNodeService,
    private readonly nodes: ConfluxNodeService,
    private readonly guardian: GuardianService,
    config: ConfigService,
  ) {
    this.tickMs =
      config.getOrThrow<GuardianConfig['inBandIntervalSeconds']>(
        'guardian.inBandIntervalSeconds',
      ) * 1000;
  }

  /**
   * How old an answer may be and still count as now: three missed rounds, so
   * one slow or lost order never flips a node to its OTLP figures.
   */
  get freshMs(): number {
    return this.tickMs * 3;
  }

  /**
   * The first round once the admin nodes' first has brought them up, so the
   * first readings arrive at boot rather than a round later.
   */
  onApplicationBootstrap(): void {
    void this.guardian
      .ready()
      .then(() => this.adminNodes.firstRound)
      .then(
        () => this.run(),
        () => undefined,
      );
  }

  onApplicationShutdown(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  private async run(): Promise<void> {
    if (this.stopped) return;
    await this.tick();
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.run(), this.tickMs);
    this.timer.unref();
  }

  /** The last report from a node, if it has been asked. */
  reportOf(nodeId: string): InBandReport | null {
    return this.reports.get(nodeId) ?? null;
  }

  /**
   * One round: ask every active node in every realm whose admin node can
   * order telemetry. `AdminNodeService` keeps the admin nodes in line with the
   * realms on its own. Never throws.
   */
  async tick(): Promise<void> {
    const observing = this.adminNodes.observing();
    const activeRealms = new Set(observing.map((o) => o.realm.id));
    const liveNodes = new Set<string>();
    const failedRealms = new Set<string>();

    // Every realm, and every node in it, at once. Asked in turns, a round
    // waits out the order's deadline for each member it cannot reach, and a
    // realm with enough of those outlasts the freshness window, flipping the
    // healthy members to their OTLP figures.
    await Promise.allSettled(
      observing.map(async ({ realm, client }) => {
        try {
          const nodes = await this.nodes.roster(realm.id);
          // An observer runs no anchor, so there is nothing to ask it.
          const active = nodes.filter(
            (node) => node.status === 'active' && !node.observer,
          );
          for (const node of active) {
            liveNodes.add(node.id);
            this.nodeRealm.set(node.id, realm.id);
          }
          await Promise.all(
            active.map((node) => this.ask(client, node.id, node.anchorId)),
          );
        } catch (error) {
          failedRealms.add(realm.id);
          this.logger.error(
            `Could not ask the nodes in ${realm.name}: ${describe(error)}`,
          );
        }
      }),
    );

    // Prune reports for retired/archived realms, revoked nodes, and permanently
    // deleted nodes, while preserving fresh cached reports for active realms
    // whose admin node is momentarily restarting (`isTracked` true, not yet in
    // `observing()`).
    const now = Date.now();
    for (const [nodeId, report] of this.reports) {
      const realmId = this.nodeRealm.get(nodeId);
      if (!realmId) {
        this.reports.delete(nodeId);
        continue;
      }
      if (activeRealms.has(realmId)) {
        if (!failedRealms.has(realmId) && !liveNodes.has(nodeId)) {
          this.reports.delete(nodeId);
          this.nodeRealm.delete(nodeId);
        }
        continue;
      }
      if (
        !this.adminNodes.isTracked(realmId) ||
        now - report.askedAt.getTime() > this.freshMs
      ) {
        this.reports.delete(nodeId);
        this.nodeRealm.delete(nodeId);
      }
    }
  }

  private async ask(
    client: AdminNodeClient,
    nodeId: string,
    anchorId: string,
  ): Promise<void> {
    const previous = this.reports.get(nodeId);
    const askedAt = new Date();

    try {
      const answer = await client.collectTelemetry(anchorId, ORDER_MS);
      const reading = readingOf(answer, askedAt);
      this.reports.set(nodeId, {
        reading,
        answer: answerOf(answer, askedAt, reading),
        askedAt,
        failure: null,
      });
    } catch (error) {
      const reason = isServiceError(error) ? anchorReason(error) : null;

      if (reason === Reason.REASON_ORDER_UNREACHABLE) {
        // No path yet. Open one, so the next tick has something to go on.
        void client.connectPeer(anchorId, ORDER_MS).catch(() => undefined);
      }

      this.reports.set(nodeId, {
        reading: previous?.reading ?? null,
        answer: previous?.answer ?? null,
        askedAt,
        failure: failureOf(reason, error),
      });
    }
  }
}

/** An order's lifetime: the call's deadline. */
const ORDER_MS = 10_000;

/**
 * An answer as the console reads it.
 *
 * Uptime, connections, peers known, reachability and MTU are the member's own
 * live status. Routes served are counted from its routes. Neighbours and relay
 * circuits are its own unlabelled gauges, which anchor puts first in the
 * samples so they survive a truncated answer.
 */
export function readingOf(
  answer: CollectTelemetryResponse,
  at: Date,
): InBandReading {
  const gauge = (name: string): number | null => {
    const sample = answer.samples.find(
      (s) => s.name === name && s.labels.length === 0,
    );

    return sample?.value?.$case === 'gauge' ? sample.value.gauge : null;
  };

  return {
    at,
    uptimeSeconds: Math.floor(Number(answer.uptimeNanos / 1_000_000_000n)),
    connections: answer.connections,
    peersKnown: answer.peersKnown,
    reachability:
      answer.reachability === Reachability.REACHABILITY_UNSPECIFIED ||
      answer.reachability === Reachability.UNRECOGNIZED
        ? null
        : answer.reachability,
    overlayMtuBytes: answer.mtu > 0 ? answer.mtu : null,
    routesServed: answer.routes.filter(
      (route) => route.state === RouteState.ROUTE_STATE_SERVED,
    ).length,
    neighbours: gauge('anchor_neighbors'),
    relayCircuits: gauge('anchor_relay_circuits'),
  };
}

/** The answer whole, in a shape the console can chart without protobuf. */
export function answerOf(
  answer: CollectTelemetryResponse,
  at: Date,
  precomputed?: InBandReading,
): InBandAnswer {
  const reading = precomputed ?? readingOf(answer, at);

  return {
    at: at.toISOString(),
    uptimeSeconds: reading.uptimeSeconds,
    peersKnown: answer.peersKnown,
    connections: answer.connections,
    reachability: reading.reachability,
    mtu: reading.overlayMtuBytes,
    truncated: answer.truncated,
    samples: answer.samples.map((sample) => {
      const labels: Record<string, string> = {};
      for (let i = 0; i + 1 < sample.labels.length; i += 2) {
        labels[sample.labels[i]] = sample.labels[i + 1];
      }
      const value = sample.value;

      return {
        name: sample.name,
        labels,
        kind:
          value?.$case === 'observations'
            ? 'observations'
            : value?.$case === 'gauge'
              ? 'gauge'
              : 'counter',
        value:
          value?.$case === 'counter'
            ? Number(value.counter)
            : value?.$case === 'gauge'
              ? value.gauge
              : null,
        observations:
          value?.$case === 'observations'
            ? {
                count: Number(value.observations.count),
                sum: value.observations.sum,
                min: value.observations.min,
                max: value.observations.max,
              }
            : null,
      };
    }),
    routes: answer.routes.map((route) => ({
      prefix: route.prefix,
      via: route.via,
      state:
        route.state === RouteState.ROUTE_STATE_SERVED
          ? 'served'
          : route.state === RouteState.ROUTE_STATE_ACCEPTED
            ? 'accepted'
            : route.state === RouteState.ROUTE_STATE_REFUSED
              ? 'refused'
              : 'unknown',
      reason: route.reason,
    })),
  };
}

/** Why an order failed, in words an operator reads. */
function failureOf(reason: Reason | null, error: unknown): string {
  switch (reason) {
    case Reason.REASON_ORDER_UNREACHABLE:
      return 'no route from the admin node';
    case Reason.REASON_ORDER_TIMEOUT:
      return 'no response in time';
    case Reason.REASON_ORDER_REFUSED:
      return `the order was refused: ${describe(error)}`;
    case Reason.REASON_ORDER_FAILED:
      return `the node returned an error: ${describe(error)}`;
    default:
      return describe(error);
  }
}

function describe(error: unknown): string {
  if (isServiceError(error)) return error.details || error.message;

  return error instanceof Error ? error.message : String(error);
}
