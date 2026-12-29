import { BadRequestException } from '@nestjs/common';

import { encodeCursor } from '../common/paging';
import type { Database } from '../database/database.module';
import { dataOpRecords, nodes } from '../database/schema';
import type { AdminNodeService } from '../observability/admin-node.service';
import type { PrometheusClient } from '../observability/prometheus.client';
import type { ControlEventsService } from '../realm-control/control-events.service';
import { DataNodesService } from './data-nodes.service';
import { testSealer } from '../testing/sealer';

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
      testSealer(),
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
      testSealer(),
    );
    const res = await svc.queryAudit(
      [REALM_ID],
      { nodeId: OTHER_NODE },
      'user-sub',
    );
    expect(res).toEqual({ items: [], nextCursor: null });
    expect(queriedOps).toBe(false);
  });

  it('rejects invalid cursors with the shared paging error and returns nextCursor encoded via encodeCursor', async () => {
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => ({
              limit: () => Promise.resolve([]),
            }),
          }),
        }),
      }),
    } as unknown as Database;
    const svc = new DataNodesService(
      db,
      {} as AdminNodeService,
      {} as ControlEventsService,
      {} as PrometheusClient,
      testSealer(),
    );

    await expect(
      svc.queryAudit([REALM_ID], { cursor: 'not-a-cursor' }, null),
    ).rejects.toThrow(new BadRequestException('The cursor is invalid.'));

    const nonCanonical = Buffer.from(
      `2026-01-01T00:00:00Z|${OWNED_NODE}`,
      'utf8',
    ).toString('base64url');
    await expect(
      svc.queryAudit([REALM_ID], { cursor: nonCanonical }, null),
    ).rejects.toThrow(new BadRequestException('The cursor is invalid.'));

    const valid = encodeCursor({
      at: new Date('2026-01-02T03:04:05.678Z'),
      id: OWNED_NODE,
    });
    const alphabet =
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const trailingBit =
      valid.slice(0, -1) + alphabet[alphabet.indexOf(valid.at(-1)!) ^ 1];
    for (const bad of [`${valid}==`, `${valid}!`, trailingBit]) {
      await expect(
        svc.queryAudit([REALM_ID], { cursor: bad }, null),
      ).rejects.toThrow(new BadRequestException('The cursor is invalid.'));
    }

    const rowAt = new Date('2026-01-02T03:04:05.678Z');
    const row = {
      id: OWNED_NODE,
      realmId: REALM_ID,
      nodeId: OWNED_NODE,
      op: 'GET',
      outcome: 'ok',
      callerAnchorId: null,
      callerRealmPath: null,
      bucket: 'backups',
      objectId: 'obj',
      manifestVersion: null,
      shardIndex: null,
      bytes: 10,
      latencyMs: null,
      ruleId: null,
      grantId: null,
      pqcSuite: null,
      observedAt: rowAt,
    };
    const dbWithMore = {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => ({
              limit: () => Promise.resolve([row, { ...row, id: OTHER_NODE }]),
            }),
          }),
        }),
      }),
    } as unknown as Database;
    const svcWithMore = new DataNodesService(
      dbWithMore,
      {} as AdminNodeService,
      {} as ControlEventsService,
      {} as PrometheusClient,
      testSealer(),
    );
    const page = await svcWithMore.queryAudit([REALM_ID], { limit: 1 }, null);
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).toBe(encodeCursor({ at: rowAt, id: OWNED_NODE }));
  });
});
