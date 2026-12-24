import type { Database } from '../database/database.module';
import { dataOpRecords, nodes } from '../database/schema';
import type { AdminNodeService } from '../observability/admin-node.service';
import type { PrometheusClient } from '../observability/prometheus.client';
import type { ControlEventsService } from '../realm-control/control-events.service';
import { DataNodesService } from './data-nodes.service';

const REALM_ID = '22222222-2222-4222-8222-222222222222';
const OWNED_NODE = '44444444-4444-4444-8444-444444444444';
const OTHER_NODE = '55555555-5555-4555-8555-555555555555';

describe('DataNodesService.queryAudit scoping', () => {
  it('returns empty page without querying data_op_records when guardian-user owns no nodes', async () => {
    let queriedOps = false;
    const db = {
      select: () => ({
        from: (table: unknown) => {
          if (table === nodes) {
            return { where: () => Promise.resolve([]) };
          }
          if (table === dataOpRecords) {
            queriedOps = true;
          }
          throw new Error('unexpected query');
        },
      }),
    } as unknown as Database;

    const svc = new DataNodesService(
      db,
      {} as AdminNodeService,
      {} as ControlEventsService,
      {} as PrometheusClient,
    );
    const res = await svc.queryAudit([REALM_ID], {}, 'user-sub');
    expect(res).toEqual({ items: [], nextCursor: null });
    expect(queriedOps).toBe(false);
  });

  it('returns empty page when guardian-user filters by a node they do not own', async () => {
    let queriedOps = false;
    const db = {
      select: () => ({
        from: (table: unknown) => {
          if (table === nodes) {
            return { where: () => Promise.resolve([{ id: OWNED_NODE }]) };
          }
          if (table === dataOpRecords) {
            queriedOps = true;
          }
          throw new Error('unexpected query');
        },
      }),
    } as unknown as Database;

    const svc = new DataNodesService(
      db,
      {} as AdminNodeService,
      {} as ControlEventsService,
      {} as PrometheusClient,
    );
    const res = await svc.queryAudit(
      [REALM_ID],
      { nodeId: OTHER_NODE },
      'user-sub',
    );
    expect(res).toEqual({ items: [], nextCursor: null });
    expect(queriedOps).toBe(false);
  });
});
