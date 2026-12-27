import type { PrometheusClient, Sample } from './prometheus.client';
import { NodeMetricsService } from './node-metrics.service';
import { nodesMatcher } from './promql';
import { TelemetryService } from './telemetry.service';

/**
 * A node as Prometheus last heard it, against anchor's own numbering: the
 * `anchor_reachability` gauge counts from 0 (the daemon's enum), the field this
 * answers in counts from 1 (the proto's), which is what an in-band reading
 * carries and the console labels.
 */
describe('TelemetryService', () => {
  const node = 'b3c3d5d2-0000-4000-8000-000000000001';
  const labels = { guardian_node: node };

  const service = (values: Record<string, number>) =>
    new TelemetryService({
      instant: (query: string): Promise<Sample[]> => {
        if (query.startsWith('timestamp(')) {
          return Promise.resolve([{ labels, value: 1_900_000_000 }]);
        }
        // One query for every gauge, each answer named by its series.
        expect(query).toMatch(/^\{__name__=~"[a-z_|]+",guardian_node="/);

        return Promise.resolve(
          Object.entries(values).map(([name, value]) => ({
            labels: { ...labels, __name__: name },
            value,
          })),
        );
      },
    } as unknown as PrometheusClient);

  it('answers reachability in the proto enum’s numbering, not the gauge’s', async () => {
    // 1 is public on the gauge (unknown 0, public 1, cone 2, symmetric 3).
    const reading = await service({
      anchor_reachability: 1,
      anchor_connections: 4,
    }).forNode(node);

    expect(reading.reporting).toBe(true);
    expect(reading.reachability).toBe(2);
    expect(reading.connections).toBe(4);
  });

  it('says unknown as 1, and nothing as nothing', async () => {
    expect(
      (await service({ anchor_reachability: 0 }).forNode(node)).reachability,
    ).toBe(1);
    expect((await service({}).forNode(node)).reachability).toBeNull();
  });

  it('keeps the newest lastSeen and gauge values when multiple series exist for one guardian_node', async () => {
    const newerTs = 1_900_000_500;
    const olderTs = 1_900_000_100;
    const svc = new TelemetryService({
      instant: (query: string): Promise<Sample[]> => {
        if (query.startsWith('timestamp(')) {
          // Newer series first, stale pre-rename series second.
          return Promise.resolve([
            {
              labels: { guardian_node: node, host: 'new-host' },
              value: newerTs,
            },
            {
              labels: { guardian_node: node, host: 'old-host' },
              value: olderTs,
            },
          ]);
        }
        return Promise.resolve([
          {
            labels: {
              __name__: 'anchor_connections',
              guardian_node: node,
              host: 'new-host',
            },
            value: 12,
          },
          {
            labels: {
              __name__: 'anchor_connections',
              guardian_node: node,
              host: 'old-host',
            },
            value: 0,
          },
          {
            labels: {
              __name__: 'anchor_reachability',
              guardian_node: node,
              host: 'new-host',
            },
            value: 1,
          },
          {
            labels: {
              __name__: 'anchor_reachability',
              guardian_node: node,
              host: 'old-host',
            },
            value: 0,
          },
        ]);
      },
    } as unknown as PrometheusClient);

    const reading = await svc.forNode(node);
    expect(reading.lastSeen).toBe(new Date(newerTs * 1000).toISOString());
    expect(reading.connections).toBe(12);
    expect(reading.reachability).toBe(2);
  });
});

/**
 * A realm's series are found by its nodes as the database has them, never by
 * `guardian_realm`: the collector stamps `guardian_node` from the token a
 * report authenticated with, and the realm label is whatever the node wrote.
 */
describe('a realm, by its nodes', () => {
  const a = 'b3c3d5d2-0000-4000-8000-000000000001';
  const b = 'b3c3d5d2-0000-4000-8000-000000000002';

  const recording = () => {
    const asked: string[] = [];
    const prometheus = {
      instant: (query: string) => {
        asked.push(query);
        return Promise.resolve([]);
      },
      range: (query: string) => {
        asked.push(query);
        return Promise.resolve([]);
      },
    } as unknown as PrometheusClient;

    return { asked, prometheus };
  };

  it('names every node, and never the realm label', async () => {
    const { asked, prometheus } = recording();

    await new TelemetryService(prometheus).forNodes([a, b]);
    await new NodeMetricsService(prometheus).realmHour([a, b]);
    await new NodeMetricsService(prometheus).realmSeries([a, b], '1h');

    expect(asked).toHaveLength(5);
    for (const query of asked) {
      expect(query).toContain(`guardian_node=~"${a}|${b}"`);
      expect(query).not.toContain('guardian_realm');
    }
  });

  it('asks nothing for a realm with no nodes, rather than every node', async () => {
    const { asked, prometheus } = recording();

    expect((await new TelemetryService(prometheus).forNodes([])).size).toBe(0);
    expect(
      (await new NodeMetricsService(prometheus).realmHour([])).connections,
    ).toEqual([]);
    expect(
      await new NodeMetricsService(prometheus).realmSeries([], '24h'),
    ).toEqual({ nodes: {} });
    expect(asked).toEqual([]);
  });

  it('reads every node’s connections in one query, over the range at its step, by node', async () => {
    const asked: { query: string; start: number; end: number; step: number }[] =
      [];
    const prometheus = {
      range: (query: string, start: number, end: number, step: number) => {
        asked.push({ query, start, end, step });
        return Promise.resolve([
          { labels: { guardian_node: a }, points: [[1, 3] as const] },
          { labels: { guardian_node: b }, points: [] },
          // A series no node's label names is nobody's line.
          { labels: {}, points: [[1, 9] as const] },
        ]);
      },
    } as unknown as PrometheusClient;

    const { nodes } = await new NodeMetricsService(prometheus).realmSeries(
      [a, b],
      '24h',
    );

    expect(asked).toHaveLength(1);
    expect(asked[0].query).toBe(
      `sum by (guardian_node) (anchor_connections{guardian_node=~"${a}|${b}"})`,
    );
    expect(asked[0].end - asked[0].start).toBe(86_400);
    expect(asked[0].step).toBe(720);
    expect(nodes).toEqual({ [a]: [[1, 3]], [b]: [] });
  });

  it('escapes what it is given, for the regex and then the label', () => {
    expect(nodesMatcher([])).toBeNull();
    expect(nodesMatcher(['a.b', 'c"d'])).toBe('guardian_node=~"a\\\\.b|c\\"d"');
  });
});
