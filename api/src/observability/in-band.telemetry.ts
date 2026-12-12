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
import {
  ConfluxNodeService,
  type NodeRosterRow,
} from '../conflux-node/conflux-node.service';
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

  /**
   * Members it had no route to, by node id: whether the last connect to each
   * worked, which state the log last named, and whether a connect is out. A
   * state is logged once when it starts or changes, not every round. The
   * entry goes once an order reaches the member again, or once no realm
   * this guardian observes lists it (revoked, deleted, or its realm's admin
   * node restarting, whose new anchor starts with no connections).
   */
  private readonly routes = new Map<string, MemberRoute>();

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
    // Every realm, and every node in it, at once. Asked in turns, a round
    // waits out the order's deadline for each member it cannot reach, and a
    // realm with enough of those outlasts the freshness window, flipping the
    // healthy members to their OTLP figures.
    const seen = new Set<string>();
    let whole = true;
    await Promise.allSettled(
      this.adminNodes.observing().map(async ({ realm, client }) => {
        try {
          const nodes = await this.nodes.roster(realm.id);
          const active = nodes.filter((node) => node.status === 'active');
          await Promise.all(active.map((node) => this.ask(client, node)));

          // Forget the nodes that are no longer active in this realm.
          for (const node of nodes) {
            if (node.status !== 'active') this.forget(node.id);
            else seen.add(node.id);
          }
        } catch (error) {
          whole = false;
          this.logger.error(
            `Could not ask the nodes in ${realm.name}: ${describe(error)}`,
          );
        }
      }),
    );

    // A member no realm listed (deleted within a round, or in a realm no
    // longer observed) has nothing left to connect to. Only after a round
    // that read every realm, so a failed read forgets nobody.
    if (whole) {
      for (const id of this.routes.keys()) {
        if (!seen.has(id)) this.routes.delete(id);
      }
    }
  }

  private forget(nodeId: string): void {
    this.reports.delete(nodeId);
    this.routes.delete(nodeId);
  }

  private async ask(
    client: AdminNodeClient,
    node: Pick<NodeRosterRow, 'id' | 'name' | 'anchorId'>,
  ): Promise<void> {
    const nodeId = node.id;
    const previous = this.reports.get(nodeId);
    const askedAt = new Date();

    try {
      const answer = await client.collectTelemetry(node.anchorId, ORDER_MS);
      const reading = readingOf(answer, askedAt);
      this.reports.set(nodeId, {
        reading,
        answer: answerOf(answer, askedAt, reading),
        askedAt,
        failure: null,
      });
      const route = this.routes.get(nodeId);
      if (route) {
        this.routes.delete(nodeId);
        if (route.logged)
          this.logger.log(`${named(node)} answers in-band again.`);
      }
    } catch (error) {
      const reason = isServiceError(error) ? anchorReason(error) : null;

      if (reason === Reason.REASON_ORDER_UNREACHABLE) {
        // No path yet. Open one, so the next tick has something to go on.
        this.unreachable(client, node);
      } else if (
        reason === Reason.REASON_ORDER_TIMEOUT ||
        reason === Reason.REASON_ORDER_FAILED
      ) {
        // A route again, though the order failed on it: the log's last word
        // on the route is no longer true, and the report says what is. Only
        // for a failure that shows the order went out on a path: one with no
        // reason (the admin node's channel gone, its own deadline) or refused
        // at this end says nothing about the route. An order that hangs on a
        // path usually ends at this call's own deadline, which carries no
        // reason, before anchor's TIMEOUT can: such a member keeps its entry,
        // and the last line logged of it, until an order is answered.
        const route = this.routes.get(nodeId);
        if (route) {
          this.routes.delete(nodeId);
          if (route.logged) {
            this.logger.log(
              `${named(node)} has an in-band route again, but: ${failureOf(reason, error)}.`,
            );
          }
        }
      }

      this.reports.set(nodeId, {
        reading: previous?.reading ?? null,
        answer: previous?.answer ?? null,
        askedAt,
        failure: failureOf(reason, error),
      });
    }
  }

  /**
   * A member the admin node has no route to. If the last connect to it
   * worked and orders still find no route, that is logged; then the admin
   * node is asked to connect again, one connect at a time per member.
   */
  private unreachable(
    client: AdminNodeClient,
    node: Pick<NodeRosterRow, 'id' | 'name' | 'anchorId'>,
  ): void {
    const route = this.routes.get(node.id) ?? { connect: null, logged: null };
    this.routes.set(node.id, route);

    if (route.connect?.ok) {
      this.say(
        route,
        'unusable',
        `${named(node)}: the admin node connected to it ` +
          `(${route.connect.direct ? 'directly' : 'through a relay'}), ` +
          'yet orders to it still find no route.',
      );
    }
    if (route.pending) return;
    route.pending = true;
    void this.connect(client, node, route);
  }

  /**
   * Asks the admin node to connect to a member. Never throws: a failure that
   * follows another is logged when it is new, by its code and anchor's reason
   * rather than its words, which carry timings and addresses that differ
   * every time.
   */
  private async connect(
    client: AdminNodeClient,
    node: Pick<NodeRosterRow, 'id' | 'name' | 'anchorId'>,
    route: MemberRoute,
  ): Promise<void> {
    try {
      const { direct } = await client.connectPeer(node.anchorId, ORDER_MS);
      route.connect = { ok: true, direct };
      route.failed = 0;
    } catch (error) {
      route.connect = { ok: false };
      // Settled after the member answered or left, which ended this entry:
      // nothing to say about it.
      if (this.routes.get(node.id) !== route) return;
      // A first failure is not yet news: an admin node that has just come up
      // has not learned its members, and fails a connect to each ("unknown
      // peer") until it has, a round later. Only one that fails again is.
      route.failed = (route.failed ?? 0) + 1;
      if (route.failed < 2) return;
      const code = isServiceError(error) ? error.code : null;
      const reason = isServiceError(error) ? anchorReason(error) : null;
      this.say(
        route,
        `failed:${code}:${reason}`,
        `No in-band route to ${named(node)}, and connecting to it failed: ${describe(error)}`,
      );
    } finally {
      route.pending = false;
    }
  }

  /** Warns of a member's state, once while it holds. */
  private say(route: MemberRoute, state: string, line: string): void {
    if (route.logged === state) return;
    route.logged = state;
    this.logger.warn(line);
  }
}

/** Where the admin node stands with a member it had no route to. */
interface MemberRoute {
  /** How the last connect went, once one has settled. */
  connect: { ok: true; direct: boolean } | { ok: false } | null;
  /** The state the log last named, so it is named once while it holds. */
  logged: string | null;
  /** A connect is out: the next round does not start another. */
  pending?: boolean;
  /** Connects that failed in a row since the last that worked. */
  failed?: number;
}

/** A node as the log names it: its name, and the AnchorID an operator finds it by. */
const named = (node: Pick<NodeRosterRow, 'name' | 'anchorId'>) =>
  `${node.name} (${node.anchorId})`;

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
