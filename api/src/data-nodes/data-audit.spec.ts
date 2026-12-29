import { BadRequestException, StreamableFile } from '@nestjs/common';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

import { REQUIRED_PERMISSIONS_KEY } from '../auth/decorators';
import type { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import { encodeCursor } from '../common/paging';
import type { Database } from '../database/database.module';
import { dataOpRecords, nodes } from '../database/schema';
import type { AdminNodeService } from '../observability/admin-node.service';
import type { PrometheusClient } from '../observability/prometheus.client';
import type { ControlEventsService } from '../realm-control/control-events.service';
import type { RealmService } from '../realm/realm.service';
import {
  AllRealmsDataAuditController,
  DataAuditController,
} from './data-audit.controller';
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
      {} as RealmService,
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
      {} as RealmService,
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
      {} as RealmService,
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
      {} as RealmService,
    );
    const page = await svcWithMore.queryAudit([REALM_ID], { limit: 1 }, null);
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).toBe(encodeCursor({ at: rowAt, id: OWNED_NODE }));
  });
});

async function readStream(file: StreamableFile): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of file.getStream()) {
    chunks.push(
      Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array),
    );
  }
  return Buffer.concat(chunks).toString('utf8');
}

describe('DataNodesService.auditCsv & data-audit CSV controllers', () => {
  const ADMIN: GuardianPrincipal = {
    subject: 'admin-sub',
    username: 'admin',
    roles: [GuardianRole.Admin],
    kind: 'human',
  };
  const USER: GuardianPrincipal = {
    subject: 'user-sub',
    username: 'user',
    roles: [GuardianRole.User],
    kind: 'human',
  };

  it('streams RFC-4180 CRLF CSV with formula-prefix escaping and applies all DataAuditQueryDto filters', async () => {
    const capturedWheres: SQL[] = [];
    const rowAt = new Date('2026-12-20T01:02:03.000Z');
    const sampleRow = {
      id: OWNED_NODE,
      realmId: REALM_ID,
      nodeId: OWNED_NODE,
      op: 'PUT',
      outcome: 'ok',
      callerAnchorId: '=cmd|caller',
      callerRealmPath: '+realm',
      bucket: 'backups',
      objectId: '@evil,"quoted"',
      manifestVersion: '-v1',
      shardIndex: 0,
      bytes: 1234,
      latencyMs: 12.5,
      ruleId: '\trule',
      grantId: '\rgrant',
      pqcSuite: 'ML-KEM-1024',
      observedAt: rowAt,
    };

    const tx = {
      select: () => ({
        from: (table: unknown) => {
          if (table === nodes) {
            return { where: () => Promise.resolve([{ id: OWNED_NODE }]) };
          }
          return {
            where: (cond: SQL) => {
              capturedWheres.push(cond);
              return {
                orderBy: () => ({
                  limit: () => Promise.resolve([sampleRow]),
                }),
              };
            },
          };
        },
      }),
    };
    const db = {
      select: tx.select,
      transaction: (fn: (t: typeof tx) => Promise<void>) => fn(tx),
    } as unknown as Database;

    const svc = new DataNodesService(
      db,
      {} as AdminNodeService,
      {} as ControlEventsService,
      {} as PrometheusClient,
      testSealer(),
      {} as RealmService,
    );

    const realmAccess = {
      readableRealmIds: () => Promise.resolve([REALM_ID]),
      assertRealmAccess: () => Promise.resolve(),
      ownedNodeFilter: (u: GuardianPrincipal) =>
        u.roles.includes(GuardianRole.User) ? u.subject : null,
    } as unknown as RealmAccessService;

    const allCtrl = new AllRealmsDataAuditController(svc, realmAccess);
    const realmCtrl = new DataAuditController(svc, realmAccess);

    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        Object.getOwnPropertyDescriptor(
          AllRealmsDataAuditController.prototype,
          'csv',
        )?.value,
      ),
    ).toEqual(['data-audit:read']);
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        Object.getOwnPropertyDescriptor(DataAuditController.prototype, 'csv')
          ?.value,
      ),
    ).toEqual(['data-audit:read']);

    const query = {
      bucket: 'backups',
      op: 'PUT' as const,
      outcome: 'ok',
      nodeId: OWNED_NODE,
      callerAnchorId: '=cmd|caller',
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-31T23:59:59.000Z',
    };

    const allFile = await allCtrl.csv(query, ADMIN);
    expect(allFile.getHeaders().type).toBe('text/csv; charset=utf-8');
    expect(allFile.getHeaders().disposition).toBe(
      'attachment; filename="data-audit-2026-12-01-to-2026-12-31.csv"',
    );
    const csv = await readStream(allFile);
    const lines = csv.split('\r\n');
    expect(csv.endsWith('\r\n')).toBe(true);
    expect(lines[0]).toContain('observedAt');
    expect(lines[1]).toContain("'=cmd|caller");
    expect(lines[1]).toContain("'+realm");
    expect(lines[1]).toContain('"\'@evil,""quoted"""');
    expect(lines[1]).toContain("'-v1");
    expect(lines[1]).toContain("'\trule");
    expect(lines[1]).toContain('"\'\rgrant"');

    const sql = new PgDialect().sqlToQuery(capturedWheres[0]);
    expect(sql.params).toContain('backups');
    expect(sql.params).toContain('PUT');
    expect(sql.params).toContain('ok');
    expect(sql.params).toContain(OWNED_NODE);
    expect(sql.params).toContain('=cmd|caller');

    // Realm route with guardian-user scopes strictly to owned nodes
    const userFile = await realmCtrl.csv(
      REALM_ID,
      { nodeId: OTHER_NODE },
      USER,
    );
    const userCsv = await readStream(userFile);
    const userLines = userCsv.split('\r\n').filter(Boolean);
    expect(userLines).toHaveLength(1); // header only, no other node's rows
  });

  it('memoizes buildAuditFilter across CSV export batches so nodes is queried once', async () => {
    let nodesSelects = 0;
    let batch = 0;
    const baseRow = {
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
      bytes: 1,
      latencyMs: null,
      ruleId: null,
      grantId: null,
      pqcSuite: null,
      observedAt: new Date('2026-12-01T00:00:00.000Z'),
    };
    const tx = {
      select: () => ({
        from: (table: unknown) => {
          if (table === nodes) {
            nodesSelects += 1;
            return { where: () => Promise.resolve([{ id: OWNED_NODE }]) };
          }
          return {
            where: () => ({
              orderBy: () => ({
                limit: (lim: number) => {
                  batch += 1;
                  if (batch === 1) {
                    return Promise.resolve(
                      Array.from({ length: lim }, (_, i) => ({
                        ...baseRow,
                        id: `${i}`,
                      })),
                    );
                  }
                  if (batch === 2)
                    return Promise.resolve([{ ...baseRow, id: 'last' }]);
                  return Promise.resolve([]);
                },
              }),
            }),
          };
        },
      }),
    };
    const db = {
      select: tx.select,
      transaction: (fn: (t: typeof tx) => Promise<void>) => fn(tx),
    } as unknown as Database;

    const svc = new DataNodesService(
      db,
      {} as AdminNodeService,
      {} as ControlEventsService,
      {} as PrometheusClient,
      testSealer(),
      {} as RealmService,
    );

    const stream = svc.auditCsv([REALM_ID], {}, 'user-sub');
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(
        Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array),
      );
    }
    expect(batch).toBe(2);
    expect(nodesSelects).toBe(1);
  });
});
