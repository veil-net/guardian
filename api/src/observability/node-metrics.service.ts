import { Injectable } from '@nestjs/common';

import {
  CATALOGUE,
  RANGES,
  stepFor,
  type Group,
  type Range,
  type Unit,
} from './node-metrics.catalogue';
import { PrometheusClient, type Series } from './prometheus.client';
import { nodeSelector, nodesMatcher } from './promql';

/** One chart of the panel's history, as Prometheus answered it. */
export interface MetricChartView {
  id: string;
  group: Group;
  title: string;
  unit: Unit;
  /** One series, or two sharing the unit. Empty points: nothing exported. */
  series: { key: string; label: string; points: [number, number][] }[];
  /**
   * For a labelled metric: its label values by mean over the range, the five
   * largest and the rest folded into `other`.
   */
  breakdown: { label: string; mean: number }[] | null;
}

export interface NodeHistoryView {
  range: Range;
  start: number;
  end: number;
  step: number;
  charts: MetricChartView[];
}

/**
 * One node's history: every chart in the catalogue, over one range.
 *
 * All of it in one response, because the panel draws all of it at once and the
 * API is throttled per client. Every query goes at once: a catalogue run is a
 * hundred-odd range queries, each small, and Prometheus runs them twenty at a
 * time (its own `--query.max-concurrency`) and queues the rest, so nothing here
 * needs to pace them and no chart waits on a batch ahead of it.
 */
@Injectable()
export class NodeMetricsService {
  constructor(private readonly prometheus: PrometheusClient) {}

  configured(): boolean {
    return this.prometheus.configured();
  }

  async history(nodeId: string, range: Range): Promise<NodeHistoryView> {
    const end = Math.floor(Date.now() / 1000);
    const start = end - RANGES[range];
    const { step, window } = stepFor(range);
    const selector = nodeSelector(nodeId);

    const ask = (query: string) =>
      this.prometheus.range(query, start, end, step);

    const charts = await Promise.all(
      CATALOGUE.map(async (spec): Promise<MetricChartView> => {
        const by = spec.by;
        const [series, breakdown] = await Promise.all([
          Promise.all(
            spec.series.map(async (s) => ({
              key: s.key,
              label: s.label,
              points: first(await ask(s.expr(selector, window))),
            })),
          ),
          by
            ? ask(by.expr(selector, window)).then((rows) =>
                breakdownOf(rows, by.label),
              )
            : null,
        ]);

        return {
          id: spec.id,
          group: spec.group,
          title: spec.title,
          unit: spec.unit,
          series,
          breakdown,
        };
      }),
    );

    return { range, start, end, step, charts };
  }

  /**
   * A realm's last hour, summed across its nodes: connections and relay
   * circuits, every 30 s. What the Telemetry page's live card draws, from the
   * store rather than invented. The nodes are the realm's as the database has
   * them, never its `guardian_realm` label (`nodesMatcher`).
   */
  async realmHour(nodeIds: readonly string[]): Promise<{
    start: number;
    end: number;
    connections: [number, number][];
    relay: [number, number][];
  }> {
    const end = Math.floor(Date.now() / 1000);
    const start = end - 3600;
    const matcher = nodesMatcher(nodeIds);
    if (!matcher) return { start, end, connections: [], relay: [] };
    const selector = `{${matcher}}`;
    const [connections, relay] = await Promise.all([
      this.prometheus.range(
        `sum(anchor_connections${selector})`,
        start,
        end,
        30,
      ),
      this.prometheus.range(
        `sum(anchor_relay_circuits${selector})`,
        start,
        end,
        30,
      ),
    ]);

    return { start, end, connections: first(connections), relay: first(relay) };
  }
}

/** The one series an aggregated query answers, or none. */
function first(series: Series[]): [number, number][] {
  return series[0]?.points ?? [];
}

/**
 * A labelled metric's label values by their mean over the range, largest
 * first, the five largest kept and the rest summed into `other`: a breakdown a
 * reader can take in, rather than a line per reason.
 */
export function breakdownOf(
  series: Series[],
  label: string,
): { label: string; mean: number }[] {
  const means = series
    .map((s) => ({
      label: s.labels[label] ?? '—',
      mean: s.points.length
        ? s.points.reduce((sum, [, v]) => sum + v, 0) / s.points.length
        : 0,
    }))
    .filter((x) => x.mean > 0)
    .sort((a, b) => b.mean - a.mean);

  if (means.length <= 6) return means;

  const rest = means.slice(5).reduce((sum, x) => sum + x.mean, 0);

  return [...means.slice(0, 5), { label: 'other', mean: rest }];
}
