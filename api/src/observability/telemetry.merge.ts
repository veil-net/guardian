import type { InBandReport } from './in-band.telemetry';
import type { NodeTelemetry } from './telemetry.service';

/**
 * What the routes say about one node: the figures, where they came from, and
 * what the last in-band attempt found.
 */
export interface NodeTelemetryView extends NodeTelemetry {
  /**
   * Which path the figures came from: a fresh in-band answer, Prometheus, or
   * neither. In-band wins when fresh, because it is the node's own report of
   * now; OTLP is what a node exported, as of its last export.
   */
  source: 'in-band' | 'otlp' | null;

  /** How long the node's anchor has been up. In-band only: OTLP carries none. */
  uptimeSeconds: number | null;

  /** The last time the admin node asked, and why it failed if it did. */
  inBand: { askedAt: string | null; failure: string | null };

  /**
   * When the node's own OTLP export was last sampled, whichever source the
   * figures came from: the other path's evidence, kept apart so neither can
   * hide the other going quiet.
   */
  otlpLastSeen: string | null;
}

/**
 * How old an in-band answer may be and still count as now: three missed
 * rounds of the poller, at its default 30 s. `InBandTelemetry.freshMs` is the
 * same three rounds at the interval this deployment runs.
 */
export const FRESH_MS = 90_000;

/**
 * One node's view, from whatever each source has.
 *
 * Field by field rather than all-or-nothing on the fallbacks: anchor answers
 * neighbours and relay circuits as samples, which a truncated answer can drop,
 * and Prometheus may still hold the node's own export of them.
 */
export function mergeTelemetry(
  otlp: NodeTelemetry | null,
  report: InBandReport | null,
  now = Date.now(),
  freshMs = FRESH_MS,
): NodeTelemetryView {
  const inBand = {
    askedAt: report?.askedAt.toISOString() ?? null,
    failure: report?.failure ?? null,
  };
  const reading = report?.reading;
  const otlpLastSeen = otlp?.reporting ? otlp.lastSeen : null;

  if (reading && now - reading.at.getTime() <= freshMs) {
    return {
      reporting: true,
      lastSeen: reading.at.toISOString(),
      connections: reading.connections,
      peersKnown: reading.peersKnown,
      neighbours: reading.neighbours ?? otlp?.neighbours ?? null,
      reachability: reading.reachability ?? otlp?.reachability ?? null,
      overlayMtuBytes: reading.overlayMtuBytes ?? otlp?.overlayMtuBytes ?? null,
      routesServed: reading.routesServed,
      relayCircuits: reading.relayCircuits ?? otlp?.relayCircuits ?? null,
      source: 'in-band',
      uptimeSeconds: reading.uptimeSeconds,
      inBand,
      otlpLastSeen,
    };
  }

  if (otlp?.reporting) {
    return {
      ...otlp,
      source: 'otlp',
      uptimeSeconds: null,
      inBand,
      otlpLastSeen,
    };
  }

  return { ...silent(), inBand };
}

/** A node nobody has heard from, by either path. */
export function silent(): NodeTelemetryView {
  return {
    reporting: false,
    lastSeen: null,
    connections: null,
    peersKnown: null,
    neighbours: null,
    reachability: null,
    overlayMtuBytes: null,
    routesServed: null,
    relayCircuits: null,
    source: null,
    uptimeSeconds: null,
    inBand: { askedAt: null, failure: null },
    otlpLastSeen: null,
  };
}
