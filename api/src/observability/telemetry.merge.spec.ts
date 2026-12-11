import { Reachability } from '../anchor/gen/anchor/v1/common';
import {
  CollectTelemetryResponse,
  RouteState,
} from '../anchor/gen/anchor/v1/node';
import { loadAnchorConfig } from '../anchor/anchor.config';
import { readingOf, type InBandReport } from './in-band.telemetry';
import { adminNodeDaemonConfig } from './admin-node.service';
import { mergeTelemetry } from './telemetry.merge';
import type { NodeTelemetry } from './telemetry.service';

const NOW = Date.UTC(2026, 9, 8, 12, 0, 0);

/** Three missed rounds at the default 30 s, as `InBandTelemetry.freshMs` has it. */
const FRESH_MS = 90_000;

const otlp: NodeTelemetry = {
  reporting: true,
  lastSeen: new Date(NOW - 20_000).toISOString(),
  connections: 3,
  peersKnown: 5,
  neighbours: 4,
  reachability: null,
  overlayMtuBytes: null,
  routesServed: 1,
  relayCircuits: 2,
};

const answer = CollectTelemetryResponse.fromPartial({
  peer: 'anchorabc',
  uptimeNanos: 3_725_500_000_000n,
  peersKnown: 7,
  connections: 6,
  reachability: Reachability.REACHABILITY_NAT_CONE,
  mtu: 1380,
  samples: [
    {
      name: 'anchor_neighbors',
      labels: [],
      value: { $case: 'gauge', gauge: 6 },
    },
    // Labelled: per-peer, and not the node's own gauge.
    {
      name: 'anchor_relay_circuits',
      labels: ['peer', 'xyz'],
      value: { $case: 'gauge', gauge: 99 },
    },
  ],
  routes: [
    { prefix: '10.9.0.0/24', state: RouteState.ROUTE_STATE_SERVED },
    { prefix: '10.8.0.0/24', state: RouteState.ROUTE_STATE_ACCEPTED },
  ],
});

const report = (
  ageMs: number,
  failure: string | null = null,
): InBandReport => ({
  reading: readingOf(answer, new Date(NOW - ageMs)),
  answer: null,
  askedAt: new Date(NOW - 1_000),
  failure,
});

describe('readingOf', () => {
  it('maps an answer to what the console reads', () => {
    const reading = readingOf(answer, new Date(NOW));

    expect(reading).toMatchObject({
      uptimeSeconds: 3725,
      connections: 6,
      peersKnown: 7,
      reachability: Reachability.REACHABILITY_NAT_CONE,
      overlayMtuBytes: 1380,
      // Served, not accepted: a route this node forwards for the realm.
      routesServed: 1,
      neighbours: 6,
      // Only the node's own, unlabelled gauge counts; none came back.
      relayCircuits: null,
    });
  });

  it('reads an unspecified reachability and a zero MTU as unknown', () => {
    const reading = readingOf(
      CollectTelemetryResponse.fromPartial({ mtu: 0 }),
      new Date(NOW),
    );

    expect(reading.reachability).toBeNull();
    expect(reading.overlayMtuBytes).toBeNull();
  });
});

describe('mergeTelemetry', () => {
  it('prefers a fresh in-band answer, filling only what it lacks from OTLP', () => {
    const view = mergeTelemetry(otlp, report(5_000), NOW, FRESH_MS);

    expect(view.source).toBe('in-band');
    expect(view.connections).toBe(6);
    expect(view.uptimeSeconds).toBe(3725);
    // Not in the answer's own gauges: taken from the node's export.
    expect(view.relayCircuits).toBe(2);
    expect(view.lastSeen).toBe(new Date(NOW - 5_000).toISOString());
    // And the OTLP path's own evidence, kept beside it.
    expect(view.otlpLastSeen).toBe(otlp.lastSeen);
  });

  it('falls back to OTLP once the in-band answer is stale', () => {
    const view = mergeTelemetry(
      otlp,
      report(FRESH_MS + 1, 'no path'),
      NOW,
      FRESH_MS,
    );

    expect(view.source).toBe('otlp');
    expect(view.connections).toBe(3);
    expect(view.uptimeSeconds).toBeNull();
    // And says why the admin node has nothing newer.
    expect(view.inBand.failure).toBe('no path');
  });

  it('judges staleness by the round this deployment runs, not the default', () => {
    // Three missed 5 s rounds: an answer 16 s old is no longer now.
    const quick = 15_000;
    expect(mergeTelemetry(otlp, report(14_000), NOW, quick).source).toBe(
      'in-band',
    );
    expect(mergeTelemetry(otlp, report(16_000), NOW, quick).source).toBe(
      'otlp',
    );
  });

  it('reports a node nobody has heard from as silent, never as zero', () => {
    const view = mergeTelemetry(null, null, NOW, FRESH_MS);

    expect(view.reporting).toBe(false);
    expect(view.source).toBeNull();
    expect(view.connections).toBeNull();
  });
});

describe('adminNodeDaemonConfig', () => {
  it('runs each admin node as a daemon of its own that signs nothing', () => {
    const base = loadAnchorConfig({});
    const config = adminNodeDaemonConfig(base, {
      id: '6a2812b3-576d-4a81-bf56-5e00089317f4',
      name: 'office',
    });

    expect(config.allowCredentials).toBe(false);
    expect(config.runtimeDir).toBe('/var/lib/anchor/admin/6a2812b3576d');
    expect(config.socketPath.startsWith(config.runtimeDir)).toBe(true);
    expect(config.pidFile).not.toBe(base.pidFile);
    expect(config.name).toBe('admin node office');
  });

  it('refuses a socket path the platform cannot bind', () => {
    const base = { ...loadAnchorConfig({}), runtimeDir: '/x'.repeat(60) };

    expect(() =>
      adminNodeDaemonConfig(base, { id: '6a2812b3-576d', name: 'a' }),
    ).toThrow(/platform limit/);
  });
});
