import type { PrometheusClient, Sample } from './prometheus.client';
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
});
